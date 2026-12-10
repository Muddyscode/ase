/* eslint-disable @typescript-eslint/require-await -- mock providers: async so a throw inside becomes a rejection, as from a real HTTP client. */
/**
 * Mock rails (ADR 0009, 2.11): a card issuer, a transfer provider and a
 * biller that behave like real ones closely enough to break our code, and
 * that keep their own record of what really happened.
 *
 * Each call asks a fault plan what to do. The faults are the ones that
 * matter for money:
 *   - "fail"          a certain refusal; nothing happened
 *   - "timeout"       no answer before the deadline; nothing happened
 *   - "timeout_after" no answer before the deadline, but it DID happen
 *   - "lost"          it happened, and the answer says "unknown"
 *   - "throw_before"  the connection broke before the provider acted
 *   - "throw_after"   the connection broke after the provider acted
 *   - "garbage"       it happened, and the answer is malformed
 *
 * The record ("truth") is what the chaos test checks: how many live cards
 * each intent really has at the issuer, and how many transfers or bills
 * really moved money for it. It never deduplicates by our reference, so a
 * second send would show up as a second transfer.
 */
import {
  Money,
  type AuthorisationAnswer,
  type ChargeRequest,
  type Instant,
  type ProviderId,
  type RailEvent,
} from "@ase/domain";
import { randomInt } from "node:crypto";
import type {
  BillAdapter,
  CardDetails,
  CardMetadata,
  CardResult,
  CreateCardRequest,
  IssuerAdapter,
  PayoutRequest,
  PayoutResult,
  Timer,
  TransferAdapter,
  WebhookReceiver,
} from "@ase/application";
import { MOCK_WEBHOOK_SECRET, mockReceiver, signEvent, type SignedDelivery } from "./mock-webhooks";

export const FAULTS = [
  "fail",
  "timeout",
  "timeout_after",
  "lost",
  "throw_before",
  "throw_after",
  "garbage",
] as const;
export type Fault = "ok" | (typeof FAULTS)[number];

/** Which operation is asking, so a plan can treat them differently. */
export type Operation = "create" | "find" | "send" | "query" | "close" | "freeze";

export type FaultPlan = (op: Operation) => Fault;

export const noFaults: FaultPlan = () => "ok";

/** Mulberry32: small, fast and seeded, so a failing chaos run can be replayed. */
export function seededRandom(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Each call fails with probability `rate`, the fault chosen at random. */
export function randomFaults(random: () => number, rate: number): FaultPlan {
  return () => {
    if (random() >= rate) return "ok";
    return FAULTS[Math.floor(random() * FAULTS.length)] ?? "fail";
  };
}

export class MockRailError extends Error {}

/**
 * Wait for `deadlineMs` and then report unknown, as an HTTP client with a
 * timeout would. The use case's own deadline usually fires first.
 */
async function silence<T>(timer: Timer, deadlineMs: number, answer: T): Promise<T> {
  await timer.after(deadlineMs).elapsed;
  return answer;
}

const UNKNOWN = { status: "unknown" } as const;
/** Not a valid result for either port: the use case must treat it as unknown. */
const GARBAGE = { status: "issued", cardRef: "", last4: "12" } as unknown;

// --- Card issuer ----------------------------------------------------------------

export interface MockCard {
  readonly cardRef: string;
  readonly last4: string;
  readonly metadata: CardMetadata;
  readonly merchant: string;
  readonly limitMinor: bigint;
  readonly expiresAt: Instant;
  status: "active" | "frozen" | "closed";
  /**
   * A made-up number in a range no payment card uses (it starts 0000; ISO
   * 7812 gives first digit 0 to no card network), valid by the Luhn check.
   * Held only here, in memory, as a real issuer holds it (ADR 0012, A7).
   */
  readonly number: string;
  readonly cvc: string;
  /** Cents the merchant took, and cents it gave back. */
  captured: bigint;
  refunded: bigint;
}

/** What the issuer tells the merchant. It also declines on its own when Àṣẹ does not answer in time. */
export type ChargeAnswer =
  AuthorisationAnswer | { readonly outcome: "decline"; readonly reason: "no_answer_in_time" };

export type AuthoriseCallback = (
  metadata: CardMetadata,
  issuerId: ProviderId,
  cardRef: string,
  charge: ChargeRequest,
) => Promise<AuthorisationAnswer>;

export interface MockIssuerOptions {
  readonly id: string;
  /**
   * Prefix for this instance's card references. Real issuer references are
   * unique everywhere, and the database holds them to that; two mock
   * instances sharing one database need different prefixes.
   */
  readonly refPrefix?: string;
  readonly timer: Timer;
  readonly faults?: FaultPlan;
  /** Money the issuer can still put on cards, in cents; null if it does not say. */
  readonly headroomMinor?: bigint | null;
  /** Àṣẹ's answer to "may this charge go through?" (ADR 0009, 2.5). */
  readonly authorise?: AuthoriseCallback;
  /** How long the issuer waits for that answer before it declines. */
  readonly authoriseDeadlineMs?: number;
  /** The issuer's own clock: cards past their expiry decline. Defaults to the system clock. */
  readonly now?: () => number;
  /** The clock for that wait, if not `timer` (tests run provider deadlines fast but this one in real time). */
  readonly authoriseTimer?: Timer;
  /** Shared secret for signed webhooks. */
  readonly webhookSecret?: string;
}

export interface MockIssuer extends IssuerAdapter {
  /** Every card ever created, by our idempotency key. */
  readonly cards: ReadonlyMap<string, MockCard>;
  /** Cards that are not closed, for one intent. */
  liveCardsFor(intentId: string): number;
  /** A merchant tries to charge a card; the issuer asks Àṣẹ first. */
  charge(cardRef: string, charge: ChargeRequest): Promise<ChargeAnswer>;
  /** The merchant takes `cents` from an approved charge; the issuer sends a signed event. */
  capture(cardRef: string, cents: bigint): SignedDelivery;
  /** The merchant gives `cents` back after a capture. */
  refund(cardRef: string, cents: bigint): SignedDelivery;
  /** Every webhook the issuer has sent, in order. */
  readonly deliveries: readonly SignedDelivery[];
  /** Whether this issuer issued a card with this number. */
  ownsNumber(number: string): boolean;
  /**
   * A merchant charges with full card details, as a real checkout does. A
   * wrong code or expiry declines without asking Àṣẹ.
   */
  chargeCard(
    card: CardDetails,
    charge: ChargeRequest,
  ): Promise<{ readonly answer: ChargeAnswer; readonly cardRef: string | null }>;
}

/** 16 digits starting 0000, the last a Luhn check digit. */
export function mockCardNumber(): string {
  let body = "0000";
  while (body.length < 15) body += String(randomInt(10));
  return body + luhnDigit(body);
}

function luhnDigit(body: string): string {
  let sum = 0;
  for (let i = 0; i < body.length; i++) {
    let d = Number(body[body.length - 1 - i]);
    if (i % 2 === 0) {
      d *= 2;
      if (d > 9) d -= 9;
    }
    sum += d;
  }
  return String((10 - (sum % 10)) % 10);
}

/** Expiry month and year of a card, in UTC. */
function expiryOf(expiresAt: Instant): { expMonth: number; expYear: number } {
  const d = new Date(expiresAt);
  return { expMonth: d.getUTCMonth() + 1, expYear: d.getUTCFullYear() };
}

export function mockIssuer(options: MockIssuerOptions): MockIssuer {
  const { timer } = options;
  const faults = options.faults ?? noFaults;
  const id = options.id as ProviderId;
  const byKey = new Map<string, MockCard>();
  const byRef = new Map<string, MockCard>();
  const byNumber = new Map<string, MockCard>();
  let issued = 0;
  const secret = options.webhookSecret ?? MOCK_WEBHOOK_SECRET;
  const deliveries: SignedDelivery[] = [];
  const emit = (kind: RailEvent["kind"], cardRef: string, cents: bigint | null) => {
    const event: RailEvent = {
      // Unique everywhere, as a real issuer's event ids are.
      eventKey: `${id}_${options.refPrefix ?? "card"}_evt_${deliveries.length + 1}`,
      kind,
      reference: null,
      cardRef,
      amount: cents === null ? null : Money.of(cents, "USD"),
    };
    const d = signEvent(secret, event);
    deliveries.push(d);
    return d;
  };

  const issue = (req: CreateCardRequest, key: string): MockCard => {
    const existing = byKey.get(key);
    if (existing !== undefined) return existing; // the same key, the same card
    issued += 1;
    const card: MockCard = {
      cardRef: `${id}_${options.refPrefix ?? "card"}_${issued}`,
      last4: String(1000 + (issued % 9000)),
      metadata: req.metadata,
      merchant: req.merchant,
      limitMinor: req.limit.minor,
      expiresAt: req.expiresAt,
      status: "active",
      number: mockCardNumber(),
      cvc: String(randomInt(1000)).padStart(3, "0"),
      captured: 0n,
      refunded: 0n,
    };
    byKey.set(key, card);
    byRef.set(card.cardRef, card);
    byNumber.set(card.number, card);
    return card;
  };
  const answer = (c: MockCard): CardResult => ({
    status: "issued",
    cardRef: c.cardRef,
    last4: c.last4,
    expiresAt: c.expiresAt,
  });

  return {
    id,
    webhooks: mockReceiver(secret),
    deliveries,
    cards: byKey,
    liveCardsFor: (intentId) =>
      [...byKey.values()].filter((c) => c.metadata.intentId === intentId && c.status !== "closed")
        .length,

    async createCard(req, key, deadlineMs) {
      switch (faults("create")) {
        case "ok":
          return answer(issue(req, key));
        case "fail":
          return { status: "failed", retryable: true, reason: "issuer declined to create" };
        case "timeout":
          return silence(timer, deadlineMs, UNKNOWN);
        case "timeout_after":
          issue(req, key);
          return silence(timer, deadlineMs, UNKNOWN);
        case "lost":
          issue(req, key);
          return UNKNOWN;
        case "throw_before":
          throw new MockRailError("connection reset before the issuer acted");
        case "throw_after":
          issue(req, key);
          throw new MockRailError("connection reset after the issuer acted");
        case "garbage":
          issue(req, key);
          return GARBAGE as CardResult;
      }
    },

    async findCard(key, deadlineMs) {
      const f = faults("find");
      if (f === "timeout" || f === "timeout_after") return silence(timer, deadlineMs, UNKNOWN);
      if (f === "throw_before" || f === "throw_after") throw new MockRailError("lookup failed");
      if (f !== "ok") return UNKNOWN;
      const card = byKey.get(key);
      return card === undefined
        ? { status: "failed", retryable: false, reason: "no card for this key" }
        : answer(card);
    },

    async freezeCard(cardRef) {
      const f = faults("freeze");
      const card = byRef.get(cardRef);
      if (f === "throw_before" || f === "fail" || f === "timeout") {
        throw new MockRailError("freeze failed");
      }
      if (card?.status === "active") card.status = "frozen";
      if (f !== "ok") throw new MockRailError("freeze answer lost");
    },

    async closeCard(cardRef) {
      const f = faults("close");
      const card = byRef.get(cardRef);
      if (f === "throw_before" || f === "fail" || f === "timeout") {
        throw new MockRailError("close failed");
      }
      if (card !== undefined && card.status !== "closed") {
        card.status = "closed";
        emit("card_closed", cardRef, null);
      }
      if (f !== "ok") throw new MockRailError("close answer lost");
    },

    async getHealth() {
      return { headroomMinor: options.headroomMinor ?? null };
    },

    async revealCard(cardRef) {
      const card = byRef.get(cardRef);
      if (card === undefined || card.status !== "active") return null;
      if ((options.now ?? Date.now)() >= card.expiresAt) return null;
      return { number: card.number, cvc: card.cvc, ...expiryOf(card.expiresAt) };
    },

    ownsNumber: (number) => byNumber.has(number),

    async chargeCard(details, charge) {
      const card = byNumber.get(details.number);
      if (card === undefined) {
        return { answer: { outcome: "decline", reason: "card_not_active" }, cardRef: null };
      }
      const exp = expiryOf(card.expiresAt);
      if (
        details.cvc !== card.cvc ||
        details.expMonth !== exp.expMonth ||
        details.expYear !== exp.expYear
      ) {
        return { answer: { outcome: "decline", reason: "card_not_active" }, cardRef: card.cardRef };
      }
      return { answer: await this.charge(card.cardRef, charge), cardRef: card.cardRef };
    },

    capture(cardRef, cents) {
      const card = byRef.get(cardRef);
      if (card === undefined) throw new MockRailError("no such card");
      card.captured += cents;
      return emit("card_capture", cardRef, cents);
    },

    refund(cardRef, cents) {
      const card = byRef.get(cardRef);
      if (card === undefined) throw new MockRailError("no such card");
      card.refunded += cents;
      return emit("card_refund", cardRef, cents);
    },

    async charge(cardRef, charge) {
      const card = byRef.get(cardRef);
      if (card === undefined || card.status !== "active") {
        return { outcome: "decline", reason: "card_not_active" };
      }
      if ((options.now ?? Date.now)() >= card.expiresAt) {
        return { outcome: "decline", reason: "card_expired" };
      }
      const ask = options.authorise;
      if (ask === undefined) return { outcome: "decline", reason: "card_not_active" };
      // Fail closed: no answer in time, or a broken answer, is a decline.
      const wait = (options.authoriseTimer ?? timer).after(options.authoriseDeadlineMs ?? 2_000);
      try {
        return await Promise.race<ChargeAnswer>([
          ask(card.metadata, id, cardRef, charge).catch((): ChargeAnswer => ({
            outcome: "decline",
            reason: "no_answer_in_time",
          })),
          wait.elapsed.then((): ChargeAnswer => ({
            outcome: "decline",
            reason: "no_answer_in_time",
          })),
        ]);
      } finally {
        wait.cancel();
      }
    },
  };
}

// --- Transfers and bills --------------------------------------------------------

export interface MovedMoney {
  readonly reference: string;
  readonly providerRef: string;
  readonly amountMinor: bigint;
  /** It came back after it settled. */
  reversed: boolean;
}

/** ₦35: the provider's fee per payout, in kobo, unless a test sets another. */
export const MOCK_PAYOUT_FEE_MINOR = 3_500n;

export interface MockPayoutOptions {
  readonly id: string;
  readonly timer: Timer;
  readonly faults?: FaultPlan;
  readonly headroomMinor?: bigint | null;
  /** The fee each payout reports, in kobo; null to report none. */
  readonly feeMinor?: bigint | null;
  /** Shared secret for signed webhooks. */
  readonly webhookSecret?: string;
  /** Keeps event ids unique when several mock instances share a database. */
  readonly refPrefix?: string;
}

interface PayoutCore {
  readonly id: ProviderId;
  /** Every movement of money, in order; never deduplicated. */
  readonly moved: readonly MovedMoney[];
  /** Movements whose reference belongs to this intent. */
  movedFor(intentId: string): number;
  send(req: PayoutRequest, deadlineMs: number): Promise<PayoutResult>;
  get(reference: string, deadlineMs: number): Promise<PayoutResult>;
  getHealth(): Promise<{ headroomMinor: bigint | null }>;
  readonly webhooks: WebhookReceiver;
  /** Every webhook the provider has sent, in order. */
  readonly deliveries: readonly SignedDelivery[];
  /** A settled payment comes back (a bank returned it); the provider sends an event. */
  reverse(reference: string): SignedDelivery;
}

function payoutCore(options: MockPayoutOptions): PayoutCore {
  const { timer } = options;
  const faults = options.faults ?? noFaults;
  const id = options.id as ProviderId;
  const moved: MovedMoney[] = [];
  const secret = options.webhookSecret ?? MOCK_WEBHOOK_SECRET;
  const deliveries: SignedDelivery[] = [];
  const feeMinor = options.feeMinor === undefined ? MOCK_PAYOUT_FEE_MINOR : options.feeMinor;
  const fee = feeMinor === null ? {} : { fee: Money.of(feeMinor, "NGN") };

  const emit = (reference: string): SignedDelivery => {
    // A payout event is only a hint: the worker asks the provider (ADR 0010, 2.5).
    const d = signEvent(secret, {
      eventKey: `${id}_${options.refPrefix ?? "pay"}_evt_${deliveries.length + 1}`,
      kind: "payout_update",
      reference,
      cardRef: null,
      amount: null,
    });
    deliveries.push(d);
    return d;
  };

  const move = (req: PayoutRequest): MovedMoney => {
    const m = {
      reference: req.reference,
      providerRef: `${id}_${moved.length + 1}`,
      amountMinor: req.amount.minor,
      reversed: false,
    };
    moved.push(m);
    emit(req.reference);
    return m;
  };

  return {
    id,
    moved,
    movedFor: (intentId) => moved.filter((m) => m.reference.startsWith(`${intentId}:`)).length,
    async send(req, deadlineMs) {
      switch (faults("send")) {
        case "ok":
          return { status: "succeeded", providerRef: move(req).providerRef, ...fee };
        case "fail":
          return { status: "failed", retryable: true, reason: "provider declined" };
        case "timeout":
          return silence(timer, deadlineMs, UNKNOWN);
        case "timeout_after":
          move(req);
          return silence(timer, deadlineMs, UNKNOWN);
        case "lost":
          move(req);
          return UNKNOWN;
        case "throw_before":
          throw new MockRailError("connection reset before the provider acted");
        case "throw_after":
          move(req);
          throw new MockRailError("connection reset after the provider acted");
        case "garbage":
          move(req);
          return { status: "succeeded", providerRef: 42 } as unknown as PayoutResult;
      }
    },
    async get(reference, deadlineMs) {
      const f = faults("query");
      if (f === "timeout" || f === "timeout_after") return silence(timer, deadlineMs, UNKNOWN);
      if (f === "throw_before" || f === "throw_after") throw new MockRailError("status failed");
      if (f !== "ok") return UNKNOWN;
      const m = moved.find((x) => x.reference === reference);
      if (m === undefined) {
        return { status: "failed", retryable: false, reason: "no payment with this reference" };
      }
      return m.reversed
        ? { status: "reversed", providerRef: m.providerRef, ...fee }
        : { status: "succeeded", providerRef: m.providerRef, ...fee };
    },
    async getHealth() {
      return { headroomMinor: options.headroomMinor ?? null };
    },

    webhooks: mockReceiver(secret),
    deliveries,
    reverse(reference) {
      const m = moved.find((x) => x.reference === reference);
      if (m === undefined) throw new MockRailError("no payment with this reference");
      m.reversed = true;
      return emit(reference);
    },
  };
}

export interface MockTransfers extends TransferAdapter {
  readonly moved: readonly MovedMoney[];
  movedFor(intentId: string): number;
  readonly webhooks: WebhookReceiver;
  readonly deliveries: readonly SignedDelivery[];
  reverse(reference: string): SignedDelivery;
}

/** A transfer provider. Account numbers are 10 digits (NUBAN); any such number resolves. */
export function mockTransfers(options: MockPayoutOptions): MockTransfers {
  const core = payoutCore(options);
  return {
    id: core.id,
    moved: core.moved,
    movedFor: (intentId) => core.movedFor(intentId),
    webhooks: core.webhooks,
    deliveries: core.deliveries,
    reverse: (reference) => core.reverse(reference),
    async resolveAccount(_bankCode, accountNumber) {
      return /^[0-9]{10}$/.test(accountNumber) ? { accountName: "SANDBOX ACCOUNT" } : null;
    },
    sendTransfer: (req, _key, deadlineMs) => core.send(req, deadlineMs),
    getTransfer: (reference, deadlineMs) => core.get(reference, deadlineMs),
    getHealth: () => core.getHealth(),
  };
}

export interface MockBiller extends BillAdapter {
  readonly moved: readonly MovedMoney[];
  movedFor(intentId: string): number;
  readonly webhooks: WebhookReceiver;
  readonly deliveries: readonly SignedDelivery[];
  reverse(reference: string): SignedDelivery;
}

export function mockBiller(options: MockPayoutOptions): MockBiller {
  const core = payoutCore(options);
  return {
    id: core.id,
    moved: core.moved,
    movedFor: (intentId) => core.movedFor(intentId),
    webhooks: core.webhooks,
    deliveries: core.deliveries,
    reverse: (reference) => core.reverse(reference),
    async validateCustomer(_billerId, customerRef) {
      return customerRef.length > 0 ? { customerName: "SANDBOX CUSTOMER" } : null;
    },
    payBill: (req, _key, deadlineMs) => core.send(req, deadlineMs),
    getBill: (reference, deadlineMs) => core.get(reference, deadlineMs),
    getHealth: () => core.getHealth(),
  };
}
