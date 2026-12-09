/* eslint-disable @typescript-eslint/require-await -- fakes: async to match the Promise ports */
/**
 * Webhooks and settlement (ADR 0010) on the in-memory store, which copies
 * the database's walls.
 */
import {
  Money,
  PAYOUT_FEE_RESERVE_MINOR,
  instant,
  type Currency,
  type Instant,
  type IntentId,
  type ProviderId,
  type RailEvent,
  type WorkspaceId,
} from "@ase/domain";
import { beforeEach, describe, expect, it } from "vitest";
import type { Timer } from "../ports";
import { memoryExecution, type MemIntent, type MemoryExecution } from "../test-support";
import { authoriseCardCharge, decideCharge } from "./authorise-card-charge";
import { VOID_AFTER_EXPIRY_MS, executeIntent, type ExecutionDeps } from "./execute";
import type {
  CardResult,
  IssuerAdapter,
  PayoutResult,
  TransferAdapter,
  WebhookReceiver,
} from "./ports";
import {
  MAX_WEBHOOK_BYTES,
  NO_CAPTURE_LIMIT_MS,
  REFUND_WAIT_MS,
  authoriseRequest,
  receiveWebhook,
  utf8Length,
} from "./settle";
import { runWorker, tickWorker } from "./worker";

const WS = "11111111-1111-4111-8111-111111111111" as WorkspaceId;
const CARD = "22222222-2222-4222-8222-222222222222" as IntentId;
const PAYOUT = "33333333-3333-4333-8333-333333333333" as IntentId;
const MANDATE = "44444444-4444-4444-8444-444444444444";
const PAYEE = "55555555-5555-4555-8555-555555555555";

const TOP_UP = 500_000_00n;
const CARD_USD = 50_00n;
const CARD_NGN = 80_000_00n; // $50.00 at N1,600.00
const RATE = 160_000_000_000n;
const TRANSFER_NGN = 25_000_00n;
const FEE = 35_00n;

/** Webhooks the fakes "send": a JSON body, "signed" with a header. */
const receiver: WebhookReceiver = {
  verify: (_raw, headers) => headers["x-sig"] === "good",
  parse(raw) {
    const b = JSON.parse(raw) as {
      key?: string;
      kind?: RailEvent["kind"];
      reference?: string;
      cardRef?: string;
      minor?: string;
      currency?: Currency;
    };
    if (b.key === undefined || b.kind === undefined) return null;
    return {
      eventKey: b.key,
      kind: b.kind,
      reference: b.reference ?? null,
      cardRef: b.cardRef ?? null,
      amount:
        b.minor === undefined || b.currency === undefined
          ? null
          : Money.of(BigInt(b.minor), b.currency),
    };
  },
};

let t: number;
let mem: MemoryExecution;
const clock = { now: (): Instant => instant(t) };
const timer: Timer = { after: () => ({ elapsed: new Promise(() => undefined), cancel() {} }) };

function issuer(): IssuerAdapter & { refs: string[] } {
  const refs: string[] = [];
  return {
    id: "alpha" as ProviderId,
    webhooks: receiver,
    refs,
    async createCard(req): Promise<CardResult> {
      refs.push(`alpha-card-${refs.length + 1}`);
      return {
        status: "issued",
        cardRef: refs.at(-1) ?? "",
        last4: "4242",
        expiresAt: req.expiresAt,
      };
    },
    async findCard(): Promise<CardResult> {
      return { status: "failed", retryable: false, reason: "none" };
    },
    async freezeCard() {},
    async closeCard() {},
    async getHealth() {
      return { headroomMinor: null };
    },
  };
}

/** A transfer provider that loses its first answer, charges N35.00, and can be told the money came back. */
function transfers(): TransferAdapter & {
  reversed: boolean;
  answering: boolean;
  feeMinor: bigint;
  sent: Set<string>;
} {
  const sent = new Set<string>();
  const a = {
    id: "apay" as ProviderId,
    webhooks: receiver,
    reversed: false,
    feeMinor: FEE,
    /** Off: status queries go unanswered, as while the send is still unclear. */
    answering: false,
    sent,
    async resolveAccount() {
      return { accountName: "ADA OBI" };
    },
    async sendTransfer(req: { reference: string }): Promise<PayoutResult> {
      sent.add(req.reference);
      return { status: "unknown" };
    },
    async getTransfer(reference: string): Promise<PayoutResult> {
      if (!a.answering) return { status: "unknown" };
      if (!sent.has(reference)) return { status: "failed", retryable: false, reason: "none" };
      const fee = Money.of(a.feeMinor, "NGN");
      return a.reversed
        ? { status: "reversed", providerRef: "apay-1", fee }
        : { status: "succeeded", providerRef: "apay-1", fee };
    },
    async getHealth() {
      return { headroomMinor: null };
    },
  };
  return a;
}

let cards: ReturnType<typeof issuer>;
let payouts: ReturnType<typeof transfers>;

const deps = (): ExecutionDeps => ({
  store: mem.store,
  health: mem.health,
  rails: { issuers: [cards], transfers: [payouts], billers: [] },
  clock,
  timer,
});

const intake = (rail: string, provider: string, body: unknown, sig = "good") =>
  receiveWebhook(
    { ...deps(), sha256Hex: (text) => `h${text.length}` },
    rail,
    provider,
    typeof body === "string" ? body : JSON.stringify(body),
    { "x-sig": sig },
  );

const status = (id: string) => mem.state.intents.find((i) => i.id === id)?.status;
const bal = (kind: string, currency: "NGN" | "USD" = "NGN") => mem.balance(WS, kind, currency);
const settled = (kind: string) => mem.state.settlements.filter((s) => s.kind === kind).length;

const cardIntent: Omit<MemIntent, "status"> = {
  id: CARD,
  workspaceId: WS,
  mandateId: MANDATE,
  rail: "card",
  amountMinor: CARD_USD,
  currency: "USD",
  merchant: "openai.com",
  payeeId: null,
  task: "API credits",
  quote: { sellMinor: CARD_NGN, buyMinor: CARD_USD, rateMicro: RATE },
};

async function issuedCard(): Promise<string> {
  mem.approve(cardIntent, clock.now());
  await executeIntent(deps(), WS, CARD);
  expect(status(CARD)).toBe("card_issued");
  return cards.refs.at(-1) ?? "";
}

/** Deliver every queued job that is due, a few times over. */
async function drain() {
  for (let i = 0; i < 20; i++) if ((await runWorker(deps(), 10)).length === 0) return;
}

async function approveCharge(cardRef: string, cents = CARD_USD) {
  return authoriseCardCharge({ store: mem.store, clock })(
    { workspaceId: WS, intentId: CARD },
    "alpha" as ProviderId,
    cardRef,
    { merchant: "openai.com", amountMinor: cents, currency: "USD" },
  );
}

beforeEach(() => {
  t = 1_800_000_000_000;
  mem = memoryExecution();
  mem.topUp(WS, TOP_UP);
  mem.state.payees.push({
    id: PAYEE,
    workspaceId: WS,
    target: {
      kind: "bank_account",
      bankCode: "058",
      accountNumber: "0123456789",
      accountName: "ADA OBI",
    },
  });
  cards = issuer();
  payouts = transfers();
});

describe("intake", () => {
  it("refuses a bad signature, an unknown provider and a body over 64 KB, storing nothing", async () => {
    expect((await intake("card", "alpha", { key: "e1", kind: "card_closed" }, "bad")).status).toBe(
      401,
    );
    expect((await intake("card", "nobody", {})).status).toBe(404);
    expect((await intake("card", "alpha", "x".repeat(MAX_WEBHOOK_BYTES + 1))).status).toBe(413);
    expect(mem.state.webhooks).toHaveLength(0);
  });

  it("counts bytes, not characters", () => {
    expect(utf8Length("N")).toBe(1);
    expect(utf8Length("₦")).toBe(3); // the naira sign
  });

  it("stores a replay once and queues its work once", async () => {
    const ref = await issuedCard();
    const body = {
      key: "cap-1",
      kind: "card_capture",
      cardRef: ref,
      minor: "5000",
      currency: "USD",
    };
    const first = await intake("card", "alpha", body);
    const again = await intake("card", "alpha", body);
    expect(first.status === 200 && first.recorded.isNew).toBe(true);
    expect(again.status === 200 && again.recorded.isNew).toBe(false);
    expect(mem.state.jobs.filter((j) => j.kind === "apply_webhook")).toHaveLength(1);
  });

  it("stores a signed body it cannot read, with no work", async () => {
    const r = await intake("card", "alpha", { nonsense: true });
    expect(r.status === 200 && !r.readable).toBe(true);
    expect(mem.state.webhooks[0]?.state).toBe("unreadable");
    expect(mem.state.jobs.some((j) => j.kind === "apply_webhook")).toBe(false);
  });
});

describe("cards", () => {
  it("a full capture settles; the business pays exactly the quote", async () => {
    const ref = await issuedCard();
    await approveCharge(ref);
    await intake("card", "alpha", {
      key: "c1",
      kind: "card_capture",
      cardRef: ref,
      minor: "5000",
      currency: "USD",
    });
    await drain();
    expect(status(CARD)).toBe("settled");
    expect(bal("wallet")).toBe(TOP_UP - CARD_NGN);
    expect(bal("issuer_float", "USD")).toBe(0n);
    expect(bal("external", "USD")).toBe(CARD_USD);
  });

  it("a partial capture returns the unused dollars at the locked rate", async () => {
    const ref = await issuedCard();
    await approveCharge(ref, 30_00n);
    await intake("card", "alpha", {
      key: "c1",
      kind: "card_capture",
      cardRef: ref,
      minor: "3000",
      currency: "USD",
    });
    await drain();
    expect(bal("wallet")).toBe(TOP_UP - 48_000_00n); // $30.00 at N1,600.00
  });

  it("a capture over the limit posts nothing and goes to a person", async () => {
    const ref = await issuedCard();
    await intake("card", "alpha", {
      key: "c1",
      kind: "card_capture",
      cardRef: ref,
      minor: "5001",
      currency: "USD",
    });
    await drain();
    expect(status(CARD)).toBe("needs_attention");
    expect(settled("card_capture")).toBe(0);
    expect(bal("issuer_float", "USD")).toBe(CARD_USD);
  });

  it("a second capture with another key goes to a person; the same key does nothing", async () => {
    const ref = await issuedCard();
    const cap = { kind: "card_capture", cardRef: ref, minor: "5000", currency: "USD" };
    await intake("card", "alpha", { ...cap, key: "c1" });
    await drain();
    await intake("card", "alpha", { ...cap, key: "c1" });
    await drain();
    expect(status(CARD)).toBe("settled");
    await intake("card", "alpha", { ...cap, key: "c2" });
    await drain();
    expect(status(CARD)).toBe("needs_attention");
    expect(settled("card_capture")).toBe(1);
  });

  it("refunds come back as naira, never more than was captured", async () => {
    const ref = await issuedCard();
    await intake("card", "alpha", {
      key: "c1",
      kind: "card_capture",
      cardRef: ref,
      minor: "5000",
      currency: "USD",
    });
    await intake("card", "alpha", {
      key: "r1",
      kind: "card_refund",
      cardRef: ref,
      minor: "2000",
      currency: "USD",
    });
    await drain();
    expect(bal("wallet")).toBe(TOP_UP - CARD_NGN + 32_000_00n);
    expect(status(CARD)).toBe("settled");
    await intake("card", "alpha", {
      key: "r2",
      kind: "card_refund",
      cardRef: ref,
      minor: "3001",
      currency: "USD",
    });
    await drain();
    expect(status(CARD)).toBe("needs_attention");
    expect(settled("card_refund")).toBe(1);
  });

  it("a refund that arrives before its capture waits for it, then applies once", async () => {
    const ref = await issuedCard();
    await approveCharge(ref);
    const refund = { key: "r1", kind: "card_refund", cardRef: ref, minor: "2000", currency: "USD" };
    await intake("card", "alpha", refund);
    await drain();
    expect(settled("card_refund")).toBe(0);
    expect(mem.state.webhooks[0]?.state).toBe("queued"); // not dropped
    await intake("card", "alpha", {
      key: "c1",
      kind: "card_capture",
      cardRef: ref,
      minor: "5000",
      currency: "USD",
    });
    await drain();
    t += REFUND_WAIT_MS;
    await drain();
    expect(status(CARD)).toBe("settled");
    expect(settled("card_refund")).toBe(1);
    expect(bal("wallet")).toBe(TOP_UP - CARD_NGN + 32_000_00n);
  });

  it("an unused card is voided a minute after expiry; the whole naira comes back", async () => {
    await issuedCard();
    const card = mem.state.cards[0];
    t = (card?.expiresAt ?? 0) + VOID_AFTER_EXPIRY_MS;
    await drain();
    expect(status(CARD)).toBe("voided");
    expect(bal("wallet")).toBe(TOP_UP);
    expect(bal("hold")).toBe(0n);
    expect(bal("issuer_float", "USD")).toBe(0n);
  });

  it("an issuer's closed event voids it early", async () => {
    const ref = await issuedCard();
    await intake("card", "alpha", { key: "x1", kind: "card_closed", cardRef: ref });
    await drain();
    expect(status(CARD)).toBe("voided");
  });

  /** A closed surplus card from a failed attempt, stored after the payment's card (newest first). */
  function surplusCard(ref: string) {
    const live = mem.state.cards[0];
    if (live === undefined) throw new Error("no card");
    mem.state.cards.push({ ...live, id: "card-surplus", cardRef: ref, status: "closed" });
  }

  it("a closed surplus card never voids the payment while its own card still works", async () => {
    await issuedCard();
    surplusCard("alpha-surplus");
    // Not expired yet: the sweep must look at the open card, not the newest one.
    await drain();
    expect(status(CARD)).toBe("card_issued");
    expect(bal("wallet")).toBe(TOP_UP - CARD_NGN);
  });

  it("a surplus card's closed event changes nothing; money moving on one goes to a person", async () => {
    await issuedCard();
    surplusCard("alpha-surplus");
    await intake("card", "alpha", { key: "s1", kind: "card_closed", cardRef: "alpha-surplus" });
    await drain();
    expect(status(CARD)).toBe("card_issued");
    await intake("card", "alpha", {
      key: "s2",
      kind: "card_capture",
      cardRef: "alpha-surplus",
      minor: "100",
      currency: "USD",
    });
    await drain();
    expect(status(CARD)).toBe("needs_attention");
    expect(settled("card_capture")).toBe(0);
  });

  it("an approved charge with no capture waits, then goes to a person after 7 days", async () => {
    const ref = await issuedCard();
    await approveCharge(ref);
    t = (mem.state.cards[0]?.expiresAt ?? 0) + VOID_AFTER_EXPIRY_MS;
    await drain();
    expect(status(CARD)).toBe("card_issued");
    t += NO_CAPTURE_LIMIT_MS;
    await drain();
    expect(status(CARD)).toBe("needs_attention");
    expect(bal("issuer_float", "USD")).toBe(CARD_USD); // the hold stays
  });
});

describe("transfers", () => {
  async function sentTransfer() {
    mem.approve(
      {
        ...cardIntent,
        id: PAYOUT,
        rail: "transfer",
        amountMinor: TRANSFER_NGN,
        currency: "NGN",
        merchant: null,
        payeeId: PAYEE,
        quote: null,
      },
      clock.now(),
    );
    await executeIntent(deps(), WS, PAYOUT);
    expect(status(PAYOUT)).toBe("confirming");
    payouts.answering = true;
    return `${PAYOUT}:1`;
  }

  it("a webhook only makes us ask; the provider's answer settles it with the actual fee", async () => {
    const reference = await sentTransfer();
    await intake("transfer", "apay", { key: "w1", kind: "payout_update", reference });
    await drain();
    expect(status(PAYOUT)).toBe("settled");
    expect(bal("fees")).toBe(FEE);
    expect(bal("hold")).toBe(0n);
    expect(bal("wallet")).toBe(TOP_UP - TRANSFER_NGN - FEE);
  });

  it("a fee above the reserve posts only the reserve and goes to a person", async () => {
    payouts.feeMinor = 50_000_00n; // a misread: N50,000.00
    const reference = await sentTransfer();
    await intake("transfer", "apay", { key: "w1", kind: "payout_update", reference });
    await drain();
    expect(status(PAYOUT)).toBe("needs_attention");
    expect(mem.state.failures.find((f) => f.intentId === PAYOUT)?.code).toBe("fee_above_reserve");
    expect(bal("fees")).toBe(PAYOUT_FEE_RESERVE_MINOR);
    expect(bal("wallet")).toBe(TOP_UP - TRANSFER_NGN - PAYOUT_FEE_RESERVE_MINOR);
  });

  it("a lying webhook changes nothing: the provider has no such transfer", async () => {
    await sentTransfer();
    payouts.sent.clear();
    await intake("transfer", "apay", {
      key: "w1",
      kind: "payout_update",
      reference: `${PAYOUT}:1`,
    });
    await drain();
    expect(status(PAYOUT)).toBe("confirming"); // not found this early is not believed
  });

  it("a reversal after success returns the amount once and goes to a person, however often it is reported", async () => {
    const reference = await sentTransfer();
    await intake("transfer", "apay", { key: "w1", kind: "payout_update", reference });
    await drain();
    payouts.reversed = true;
    await intake("transfer", "apay", { key: "w2", kind: "payout_update", reference });
    await intake("transfer", "apay", { key: "w3", kind: "payout_update", reference });
    await drain();
    expect(status(PAYOUT)).toBe("needs_attention");
    expect(mem.state.failures.find((f) => f.intentId === PAYOUT)?.code).toBe("payout_reversed");
    expect(settled("payout_reversed")).toBe(1);
    expect(bal("wallet")).toBe(TOP_UP - FEE); // the fee stays posted (ADR 0010, A8)
  });

  it("a reversal check with no answer stays queued and asks again", async () => {
    const reference = await sentTransfer();
    await intake("transfer", "apay", { key: "w1", kind: "payout_update", reference });
    await drain();
    expect(status(PAYOUT)).toBe("settled");
    payouts.reversed = true;
    payouts.answering = false; // the provider goes quiet
    await intake("transfer", "apay", { key: "w2", kind: "payout_update", reference });
    await drain();
    expect(mem.state.webhooks.find((w) => w.eventKey === "w2")?.state).toBe("queued");
    payouts.answering = true;
    t += 60_000;
    await drain();
    expect(settled("payout_reversed")).toBe(1);
    expect(mem.state.webhooks.find((w) => w.eventKey === "w2")?.state).toBe("applied");
  });
});

describe("authorisation over HTTP", () => {
  it("a replayed request returns the answer already given", async () => {
    const ref = await issuedCard();
    const req = {
      issuerId: "alpha" as ProviderId,
      requestId: "auth-1",
      cardRef: ref,
      charge: { merchant: "openai.com", amountMinor: CARD_USD, currency: "USD" },
    };
    const ask = () => authoriseRequest({ store: mem.store, clock }, decideCharge, req);
    expect(await ask()).toEqual({ outcome: "approve" });
    // A new request for the same card is its second charge: declined.
    expect(
      await authoriseRequest({ store: mem.store, clock }, decideCharge, {
        ...req,
        requestId: "auth-2",
      }),
    ).toEqual({ outcome: "decline", reason: "already_used" });
    // The replay of the first still says approve, and records nothing new.
    expect(await ask()).toEqual({ outcome: "approve" });
    expect(mem.state.authorisations).toHaveLength(2);
  });

  it("an unknown card is declined", async () => {
    expect(
      await authoriseRequest({ store: mem.store, clock }, decideCharge, {
        issuerId: "alpha" as ProviderId,
        requestId: "r",
        cardRef: "nope",
        charge: { merchant: "openai.com", amountMinor: 1n, currency: "USD" },
      }),
    ).toEqual({ outcome: "decline", reason: "card_not_active" });
  });
});

describe("the worker tick", () => {
  it("matches a webhook that beat our own record, then applies it", async () => {
    mem.approve(
      {
        ...cardIntent,
        id: PAYOUT,
        rail: "transfer",
        amountMinor: TRANSFER_NGN,
        currency: "NGN",
        merchant: null,
        payeeId: PAYEE,
        quote: null,
      },
      clock.now(),
    );
    const early = await intake("transfer", "apay", {
      key: "w0",
      kind: "payout_update",
      reference: `${PAYOUT}:1`,
    });
    expect(early.status === 200 && early.recorded.workspaceId).toBeNull();
    const report = await tickWorker(deps(), 5_000);
    expect(report.matched).toBe(0); // the attempt did not exist yet when matching ran
    payouts.answering = true;
    const again = await tickWorker(deps(), 5_000);
    expect(again.matched).toBe(1);
    expect(status(PAYOUT)).toBe("settled");
  });
});
