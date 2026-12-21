/**
 * Executing an approved intent (ADR 0009).
 *
 * The one rule: write down that we are about to call, then call, then write
 * down what came back. Every attempt row exists, as `unknown`, before its
 * provider is called. An `unknown` attempt is answered by asking (re-query
 * by our key), never by calling again with a new attempt; cards alone may
 * move on, and close whatever turns up late.
 *
 * Every function here is safe to run twice, or by two workers at once:
 * each transaction locks the intent row first and re-reads before writing.
 */
import {
  Money,
  PAYOUT_FEE_RESERVE,
  STATS_WINDOW,
  cardIssuedPosting,
  feePosting,
  holdPosting,
  instant,
  isBreakerOpen,
  payoutPosting,
  rankProviders,
  recordCall,
  payoutReversedPosting,
  releasePosting,
  requestCall,
  type Instant,
  type IntentId,
  type ProviderId,
  type WorkspaceId,
} from "@ase/domain";
import type { SealDeps } from "../receipts/seal";
import type { Clock, Timer } from "../ports";
import type {
  BillAdapter,
  CardResult,
  ExecIntent,
  ExecTransaction,
  ExecutionStore,
  IssuerAdapter,
  PayoutRequest,
  PayoutResult,
  ProviderHealth,
  RailHealthStore,
  Rails,
  StoredAttempt,
  TransferAdapter,
} from "./ports";

/** Blueprint: a card call that has not answered in 4 s has failed over. */
export const CARD_DEADLINE_MS = 4_000;
/** Transfers and bills: how long one send or status query may take. */
export const PAYOUT_DEADLINE_MS = 10_000;
/** The use case enforces deadlines itself, this long after the adapter's. */
export const DEADLINE_GRACE_MS = 250;
/** A single-use card lives 30 minutes (blueprint section 3). */
export const CARD_TTL_MS = 30 * 60_000;
/** Re-query an unknown payout at these delays after the attempt (ADR 0004, 2.6). */
export const CONFIRM_DELAYS_MS: readonly number[] = [10_000, 30_000, 120_000, 600_000];
/**
 * A provider's "no payment with this reference" is believed only once the
 * attempt is this old; before that it may simply not have recorded it yet,
 * and failing over would pay twice. An assumption until the Monnify adapter
 * checks it against the provider's documentation (ADR 0009, amendment 7).
 */
export const NOT_FOUND_TRUSTED_AFTER_MS = 120_000;
/** Still unknown after this long: a person decides. */
export const CONFIRM_GIVE_UP_MS = 30 * 60_000;
/**
 * Look for a late card at these delays after its unknown attempt. The last
 * look comes after the card's own lifetime: a card we still cannot find by
 * then has expired at the issuer (and our authorisation declined it all
 * along, since we never stored it). Chaos runs showed two looks were not
 * enough: a lookup that fails twice left a surplus card open.
 */
/** A card that was never charged is voided this long after it expires (ADR 0010, 2.5). */
export const VOID_AFTER_EXPIRY_MS = 60_000;

export const SWEEP_DELAYS_MS: readonly number[] = [
  60_000,
  600_000,
  1_200_000,
  CARD_TTL_MS + 60_000,
];

export interface ExecutionDeps {
  readonly store: ExecutionStore;
  readonly health: RailHealthStore;
  readonly rails: Rails;
  readonly clock: Clock;
  readonly timer: Timer;
  /** Receipt sealing (ADR 0011); the seal_receipt job fails until it is wired. */
  readonly seal?: SealDeps;
}

export type JobOutcome =
  { readonly kind: "done" } | { readonly kind: "retry"; readonly at: Instant };
export const DONE: JobOutcome = Object.freeze({ kind: "done" });

/** Thrown when a job's payload is not what this code wrote. */
export class BadJobError extends Error {}

const UNKNOWN = Object.freeze({ status: "unknown" as const });
const LAST4 = /^[0-9]{4}$/;

/**
 * Ask a provider with a hard deadline. A throw, a late answer or a
 * malformed answer is `unknown`: we cannot tell whether it acted.
 */
async function ask<T extends CardResult | PayoutResult>(
  timer: Timer,
  deadlineMs: number,
  call: () => Promise<T>,
  valid: (r: T) => boolean,
): Promise<T | typeof UNKNOWN> {
  const wait = timer.after(deadlineMs + DEADLINE_GRACE_MS);
  try {
    const answer = await Promise.race([
      call().then(
        (r) => (valid(r) ? r : UNKNOWN),
        () => UNKNOWN,
      ),
      wait.elapsed.then(() => UNKNOWN),
    ]);
    return answer;
  } finally {
    wait.cancel();
  }
}

const validCard = (r: CardResult): boolean => {
  if (r === null || typeof r !== "object") return false;
  switch (r.status) {
    case "issued":
      return (
        typeof r.cardRef === "string" &&
        r.cardRef.length >= 1 &&
        r.cardRef.length <= 255 &&
        LAST4.test(r.last4) &&
        Number.isSafeInteger(r.expiresAt)
      );
    case "failed":
      return typeof r.retryable === "boolean" && typeof r.reason === "string";
    case "unknown":
      return true;
    default:
      return false;
  }
};

/** A fee, if given, is zero or more naira. */
const validFee = (fee: unknown): boolean =>
  fee === undefined || (fee instanceof Money && fee.currency === "NGN" && fee.minor >= 0n);

const validPayout = (r: PayoutResult): boolean => {
  if (r === null || typeof r !== "object") return false;
  switch (r.status) {
    case "succeeded":
    case "reversed":
      return (
        (r.providerRef === null ||
          (typeof r.providerRef === "string" && r.providerRef.length <= 255)) &&
        validFee(r.fee)
      );
    case "failed":
      return typeof r.retryable === "boolean" && typeof r.reason === "string";
    case "unknown":
      return true;
    default:
      return false;
  }
};

const clip = (text: string, max = 1000): string => (text.length > max ? text.slice(0, max) : text);

export const attemptKey = (intentId: IntentId, attemptNo: number): string =>
  `${intentId}:${attemptNo}`;

/**
 * What funding holds: the locked quote's naira for cards; for transfers and
 * bills, the amount plus the fee reserve (ADR 0010, 2.6).
 */
export function holdAmount(intent: ExecIntent): Money | null {
  if (intent.rail === "card") return intent.lockedQuote?.sell ?? null;
  return intent.amount.plus(PAYOUT_FEE_RESERVE);
}

/** A payout that moved no money: the whole hold back, recorded once. */
async function releasePayout(tx: ExecTransaction, intent: ExecIntent): Promise<void> {
  const held = holdAmount(intent);
  if (held === null) return;
  await tx.settle(
    {
      intentId: intent.id,
      kind: "payout_failed",
      issuerId: null,
      providerEventKey: null,
      amount: held,
    },
    releasePosting(held),
  );
}

// --- Choosing a provider ------------------------------------------------------

interface Candidate {
  readonly id: ProviderId;
  getHealth(): Promise<ProviderHealth>;
}

async function headroom(timer: Timer, c: Candidate): Promise<bigint | null> {
  const wait = timer.after(1_000);
  try {
    const h = await Promise.race([
      c.getHealth().then(
        (x) => x.headroomMinor,
        () => null,
      ),
      wait.elapsed.then(() => null),
    ]);
    return typeof h === "bigint" ? h : null;
  } finally {
    wait.cancel();
  }
}

/**
 * The best provider not yet tried for this intent whose breaker lets a call
 * out now, taking the breaker's permission (and its single trial slot, if
 * half open). null when none is left.
 */
async function pickProvider(
  deps: ExecutionDeps,
  candidates: readonly Candidate[],
  amountMinor: bigint,
): Promise<ProviderId | null> {
  if (candidates.length === 0) return null;
  const ids = candidates.map((c) => c.id);
  const now = deps.clock.now();
  const [counts, breakers, rooms] = await Promise.all([
    deps.health.stats(ids, STATS_WINDOW),
    deps.health.breakers(ids),
    Promise.all(candidates.map((c) => headroom(deps.timer, c))),
  ]);
  const ranked = rankProviders(
    candidates.map((c, i) => {
      const n = counts.find((x) => x.providerId === c.id);
      const b = breakers.get(c.id);
      return {
        providerId: c.id,
        succeeded: n?.succeeded ?? 0,
        failed: n?.failed ?? 0,
        unknown: n?.unknown ?? 0,
        p95LatencyMs: n?.p95LatencyMs ?? null,
        headroomMinor: rooms[i] ?? null,
        breakerOpen: b === undefined ? false : isBreakerOpen(b, now),
      };
    }),
    amountMinor,
  );
  for (const r of ranked) {
    const allowed = await deps.health.updateBreaker(r.providerId, (state) => {
      const p = requestCall(state, deps.clock.now());
      return { next: p.next, result: p.allowed };
    });
    if (allowed) return r.providerId;
  }
  return null;
}

async function noteOutcome(
  deps: ExecutionDeps,
  providerId: ProviderId,
  r: CardResult | PayoutResult,
): Promise<void> {
  // A certain failure about the request itself is not the provider's fault.
  const failure = r.status === "unknown" || (r.status === "failed" && r.retryable);
  await deps.health.updateBreaker(providerId, (state) => ({
    next: recordCall(state, failure ? "failure" : "ok", deps.clock.now()),
    result: undefined,
  }));
}

// --- Funding -------------------------------------------------------------

/**
 * approved -> funding, writing the hold; payouts go on to sending. Returns
 * the intent as it now stands, or null if it is not in this workspace.
 */
async function fund(tx: ExecTransaction, intentId: IntentId): Promise<ExecIntent | null> {
  const intent = await tx.lockIntent(intentId);
  if (intent === null || intent.status !== "approved") return intent;
  const naira = holdAmount(intent);
  await tx.lockWallet();
  await tx.setStatus(intentId, "approved", "funding");
  if (naira === null) {
    await tx.setStatus(intentId, "funding", "failed");
    await tx.recordFailure(
      intentId,
      "fx_not_locked",
      "A card payment reached funding without a locked FX quote.",
    );
    return { ...intent, status: "failed" };
  }
  const wallet = await tx.balance("wallet", "NGN");
  if (wallet < naira.minor) {
    await tx.setStatus(intentId, "funding", "failed");
    await tx.recordFailure(
      intentId,
      "insufficient_funds",
      "The wallet held less than this payment needs.",
    );
    return { ...intent, status: "failed" };
  }
  await tx.post(holdPosting(naira));
  if (intent.rail === "card") return { ...intent, status: "funding" };
  await tx.setStatus(intentId, "funding", "sending");
  return { ...intent, status: "sending" };
}

// --- Cards ---------------------------------------------------------------

/**
 * A card came back for `attempt`. Adopt it if the intent still needs one;
 * otherwise it is surplus and is closed. Under the intent lock, so two
 * workers cannot both adopt.
 */
async function cardIssued(
  deps: ExecutionDeps,
  ws: WorkspaceId,
  intentId: IntentId,
  attempt: { readonly attemptNo: number; readonly providerId: ProviderId },
  card: Extract<CardResult, { status: "issued" }>,
  latencyMs: number | null,
): Promise<void> {
  await deps.store.inWorkspace(ws, async (tx) => {
    const intent = await tx.lockIntent(intentId);
    if (intent === null) return;
    const attempts = await tx.attempts(intentId);
    const live = await tx.liveCard(intentId);
    if (live !== null && live.issuerId === attempt.providerId && live.cardRef === card.cardRef) {
      return; // already adopted
    }
    const otherWon = attempts.some(
      (a) => a.status === "succeeded" && a.attemptNo !== attempt.attemptNo,
    );
    const mine = attempts.find((a) => a.attemptNo === attempt.attemptNo);
    const quote = intent.lockedQuote;
    const adopt =
      intent.status === "funding" &&
      live === null &&
      !otherWon &&
      mine?.status === "unknown" &&
      quote !== null &&
      intent.mandateId !== null &&
      intent.merchant !== null;
    if (adopt && quote !== null && intent.mandateId !== null && intent.merchant !== null) {
      await tx.resolveAttempt(
        intentId,
        attempt.attemptNo,
        "succeeded",
        card.cardRef,
        null,
        latencyMs,
      );
      await tx.insertCard({
        intentId,
        mandateId: intent.mandateId,
        issuerId: attempt.providerId,
        cardRef: card.cardRef,
        last4: card.last4,
        kind: "single_use",
        merchant: intent.merchant,
        limitMinor: intent.amount.minor,
        status: "active",
        expiresAt: card.expiresAt,
      });
      await tx.setStatus(intentId, "funding", "card_issued");
      await tx.post(cardIssuedPosting(quote.sell, quote.buy));
      // Void it if it is never charged; watch for a capture if it is (ADR 0010, 2.5).
      await tx.enqueue(
        "sweep_card",
        { intent_id: intentId },
        instant(card.expiresAt + VOID_AFTER_EXPIRY_MS),
      );
      return;
    }
    // Surplus: another attempt won, or the intent has moved on. Close it.
    if (mine?.status === "unknown") {
      await tx.resolveAttempt(
        intentId,
        attempt.attemptNo,
        "failed",
        card.cardRef,
        "surplus card, closed",
        latencyMs,
      );
    }
    await tx.enqueue(
      "close_card",
      {
        intent_id: intentId,
        issuer_id: attempt.providerId,
        card_ref: card.cardRef,
        last4: card.last4,
        mandate_id: intent.mandateId,
        merchant: intent.merchant,
        limit_minor: intent.amount.minor.toString(),
        expires_at: card.expiresAt,
      },
      deps.clock.now(),
    );
  });
}

async function failCard(
  deps: ExecutionDeps,
  ws: WorkspaceId,
  intentId: IntentId,
  code: string,
  message: string,
): Promise<void> {
  await deps.store.inWorkspace(ws, async (tx) => {
    const intent = await tx.lockIntent(intentId);
    if (intent === null || intent.status !== "funding") return;
    const naira = holdAmount(intent);
    await tx.setStatus(intentId, "funding", "failed");
    if (naira !== null) await tx.post(releasePosting(naira));
    await tx.recordFailure(intentId, code, message);
    const last = (await tx.attempts(intentId)).at(-1);
    if (last?.status === "unknown") await enqueueSweep(tx, deps, intentId, last, 0);
  });
}

async function enqueueSweep(
  tx: ExecTransaction,
  deps: ExecutionDeps,
  intentId: IntentId,
  attempt: StoredAttempt,
  check: number,
): Promise<void> {
  const delay = SWEEP_DELAYS_MS[check];
  if (delay === undefined) return;
  const at = Math.max(deps.clock.now(), attempt.createdAt + delay);
  await tx.enqueue(
    "sweep_card_attempt",
    { intent_id: intentId, attempt_no: attempt.attemptNo, check },
    instant(at),
  );
}

const issuerFor = (deps: ExecutionDeps, id: ProviderId): IssuerAdapter | undefined =>
  deps.rails.issuers.find((i) => i.id === id);

async function runCard(
  deps: ExecutionDeps,
  ws: WorkspaceId,
  intentId: IntentId,
): Promise<JobOutcome> {
  // Bounded: each pass either ends, or tries a provider not tried before.
  for (let pass = 0; pass < deps.rails.issuers.length * 3 + 3; pass++) {
    const snap = await deps.store.inWorkspace(ws, async (tx) => {
      const intent = await tx.lockIntent(intentId);
      return intent === null ? null : { intent, attempts: await tx.attempts(intentId) };
    });
    if (snap === null || snap.intent.status !== "funding") return DONE;
    const { intent, attempts } = snap;
    const last = attempts.at(-1);

    if (last?.status === "unknown") {
      // Did it work? Ask once; if we still cannot tell, move on and let the sweep look later.
      const issuer = issuerFor(deps, last.providerId);
      const found = issuer
        ? await ask(
            deps.timer,
            CARD_DEADLINE_MS,
            () => issuer.findCard(last.idempotencyKey, CARD_DEADLINE_MS),
            validCard,
          )
        : UNKNOWN;
      if (found.status === "issued") {
        await cardIssued(deps, ws, intentId, last, found, null);
        continue;
      }
    }

    const tried = new Set(attempts.map((a) => a.providerId));
    const next = await pickProvider(
      deps,
      deps.rails.issuers.filter((i) => !tried.has(i.id)),
      intent.amount.minor,
    );
    if (next === null) {
      await failCard(
        deps,
        ws,
        intentId,
        "no_issuer_available",
        "No card issuer could issue this card.",
      );
      return DONE;
    }
    const issuer = issuerFor(deps, next);
    if (issuer === undefined) throw new Error(`issuer ${next} vanished`);
    const attemptNo = (last?.attemptNo ?? 0) + 1;
    const key = attemptKey(intentId, attemptNo);
    const recorded = await deps.store.inWorkspace(ws, async (tx) => {
      const now = await tx.lockIntent(intentId);
      if (now === null || now.status !== "funding") return false;
      // Another worker moved first: start the pass again from what it wrote.
      if ((await tx.attempts(intentId)).length !== attempts.length) return false;
      await tx.insertAttempt(intentId, "card", next, attemptNo, key, deps.clock.now());
      if (last?.status === "unknown") await enqueueSweep(tx, deps, intentId, last, 0);
      return true;
    });
    if (!recorded) continue;

    const metadata = { workspaceId: ws, intentId };
    const started = deps.clock.now();
    const result = await ask(
      deps.timer,
      CARD_DEADLINE_MS,
      () =>
        issuer.createCard(
          {
            metadata,
            merchant: intent.merchant ?? "",
            limit: intent.amount,
            kind: "single_use",
            expiresAt: instant(started + CARD_TTL_MS),
          },
          key,
          CARD_DEADLINE_MS,
        ),
      validCard,
    );
    const latency = Math.max(0, deps.clock.now() - started);
    await noteOutcome(deps, next, result);
    if (result.status === "issued") {
      await cardIssued(deps, ws, intentId, { attemptNo, providerId: next }, result, latency);
    } else if (result.status === "failed") {
      await deps.store.inWorkspace(ws, async (tx) => {
        await tx.lockIntent(intentId);
        await tx.resolveAttempt(intentId, attemptNo, "failed", null, clip(result.reason), latency);
      });
    }
    // unknown: the next pass asks findCard once, then moves on.
  }
  throw new Error("card execution did not settle within its pass limit");
}

// --- Transfers and bills ----------------------------------------------------

interface PayoutProvider {
  readonly id: ProviderId;
  send(req: PayoutRequest, key: string): Promise<PayoutResult>;
  get(reference: string): Promise<PayoutResult>;
  getHealth(): Promise<ProviderHealth>;
}

function payoutProviders(
  deps: ExecutionDeps,
  rail: "transfer" | "bill",
): readonly PayoutProvider[] {
  if (rail === "transfer") {
    return deps.rails.transfers.map((t: TransferAdapter) => ({
      id: t.id,
      send: (req, key) => t.sendTransfer(req, key, PAYOUT_DEADLINE_MS),
      get: (ref) => t.getTransfer(ref, PAYOUT_DEADLINE_MS),
      getHealth: () => t.getHealth(),
    }));
  }
  return deps.rails.billers.map((b: BillAdapter) => ({
    id: b.id,
    send: (req, key) => b.payBill(req, key, PAYOUT_DEADLINE_MS),
    get: (ref) => b.getBill(ref, PAYOUT_DEADLINE_MS),
    getHealth: () => b.getHealth(),
  }));
}

const PAYING: readonly string[] = ["sending", "confirming"];

/**
 * The money left: the amount goes out, the provider's fee comes out of the
 * reserve and the rest of the reserve goes back (ADR 0010, 2.6). Each
 * effect is recorded once; the status guard stops a second run first.
 */
export async function settlePayoutIn(
  tx: ExecTransaction,
  intent: ExecIntent,
  fee: Money | undefined,
): Promise<boolean> {
  if (!PAYING.includes(intent.status)) return false;
  if (!(await tx.setStatus(intent.id, intent.status, "settled"))) return false;
  const base = { intentId: intent.id, issuerId: null, providerEventKey: null } as const;
  await tx.settle(
    { ...base, kind: "payout_settled", amount: intent.amount },
    payoutPosting(intent.amount),
  );
  // Never more than the reserve automatically: a misread fee must not
  // drain the wallet. Above it, a person posts the rest (feeAboveReserve).
  const reported = fee ?? Money.zero("NGN");
  const charged = reported.minor > PAYOUT_FEE_RESERVE.minor ? PAYOUT_FEE_RESERVE : reported;
  await tx.settle(
    { ...base, kind: "payout_fee", amount: charged },
    feePosting(PAYOUT_FEE_RESERVE, charged),
  );
  return true;
}

/** A fee above the reserve: the payout stands, and a person checks the fee. Call last. */
export async function feeAboveReserve(
  tx: ExecTransaction,
  intent: ExecIntent,
  fee: Money | undefined,
): Promise<void> {
  if (fee === undefined || fee.minor <= PAYOUT_FEE_RESERVE.minor) return;
  if (!(await tx.setStatus(intent.id, "settled", "needs_attention"))) return;
  await tx.recordFailure(
    intent.id,
    "fee_above_reserve",
    `The provider reported a fee of ${fee.minor.toString()} kobo, above the reserve. Only the reserve was posted; a person checks the rest.`,
  );
}

/**
 * A settled payout came back: the amount returns to the wallet, once, and
 * the payment goes to a person (the payee's account may be closed). The
 * status move guards it as well as the settlement row: two reports of one
 * reversal find the payment no longer settled.
 */
export async function reversePayoutIn(tx: ExecTransaction, intent: ExecIntent): Promise<void> {
  if (intent.status !== "settled" || intent.rail === "card") return;
  if (!(await tx.setStatus(intent.id, "settled", "needs_attention"))) return;
  await tx.recordFailure(
    intent.id,
    "payout_reversed",
    "The provider returned this payout after it settled. The amount is back in the wallet; a person decides.",
  );
  await tx.settle(
    {
      intentId: intent.id,
      kind: "payout_reversed",
      issuerId: null,
      providerEventKey: null,
      amount: intent.amount,
    },
    payoutReversedPosting(intent.amount),
  );
}

async function settlePayout(
  deps: ExecutionDeps,
  ws: WorkspaceId,
  intentId: IntentId,
  attemptNo: number,
  answer: Extract<PayoutResult, { status: "succeeded" | "reversed" }>,
  latencyMs: number | null,
): Promise<void> {
  await deps.store.inWorkspace(ws, async (tx) => {
    const intent = await tx.lockIntent(intentId);
    if (intent === null || !PAYING.includes(intent.status)) return;
    const mine = (await tx.attempts(intentId)).find((a) => a.attemptNo === attemptNo);
    if (mine?.status === "unknown") {
      await tx.resolveAttempt(
        intentId,
        attemptNo,
        "succeeded",
        answer.providerRef,
        null,
        latencyMs,
      );
    }
    if (!(await settlePayoutIn(tx, intent, answer.fee))) return;
    if (answer.status === "reversed") await reversePayoutIn(tx, { ...intent, status: "settled" });
    else await feeAboveReserve(tx, intent, answer.fee);
  });
}

/** The failure code for a payout the bank refused (not worth trying again). */
export const PAYOUT_REFUSED = "payout_refused";

async function failPayout(
  deps: ExecutionDeps,
  ws: WorkspaceId,
  intentId: IntentId,
  code: string,
  message: string,
): Promise<void> {
  await deps.store.inWorkspace(ws, async (tx) => {
    const intent = await tx.lockIntent(intentId);
    if (intent === null || !PAYING.includes(intent.status)) return;
    // Only when nothing can still be in flight: every attempt is final.
    if ((await tx.attempts(intentId)).some((a) => a.status !== "failed")) return;
    if (!(await tx.setStatus(intentId, intent.status, "failed"))) return;
    await releasePayout(tx, intent);
    await tx.recordFailure(intentId, code, message);
  });
}

/** When to ask next about an attempt `elapsed` ms old; null once it is time to give up. */
export function nextConfirmAt(createdAt: Instant, now: Instant): Instant | null {
  const elapsed = now - createdAt;
  if (elapsed >= CONFIRM_GIVE_UP_MS) return null;
  let at = 0;
  for (const d of CONFIRM_DELAYS_MS) {
    at += d;
    if (at > elapsed) return instant(createdAt + Math.min(at, CONFIRM_GIVE_UP_MS));
  }
  const last = CONFIRM_DELAYS_MS[CONFIRM_DELAYS_MS.length - 1] ?? 600_000;
  while (at <= elapsed) at += last;
  return instant(createdAt + Math.min(at, CONFIRM_GIVE_UP_MS));
}

/** Still unknown: wait and ask again, or after 30 minutes hand it to a person. */
async function keepConfirming(
  deps: ExecutionDeps,
  ws: WorkspaceId,
  intentId: IntentId,
  attempt: StoredAttempt,
): Promise<void> {
  await deps.store.inWorkspace(ws, async (tx) => {
    const intent = await tx.lockIntent(intentId);
    if (intent === null || !PAYING.includes(intent.status)) return;
    const mine = (await tx.attempts(intentId)).find((a) => a.attemptNo === attempt.attemptNo);
    if (mine?.status !== "unknown") return;
    if (intent.status === "sending") await tx.setStatus(intentId, "sending", "confirming");
    const at = nextConfirmAt(attempt.createdAt, deps.clock.now());
    if (at === null) {
      await tx.setStatus(intentId, "confirming", "needs_attention");
      await tx.recordFailure(
        intentId,
        "unconfirmed_after_thirty_minutes",
        "The provider has not confirmed this payment after 30 minutes. A person decides; it is never sent again.",
      );
      return;
    }
    await tx.enqueue("confirm_payout", { intent_id: intentId }, at);
  });
}

async function runPayout(
  deps: ExecutionDeps,
  ws: WorkspaceId,
  intentId: IntentId,
  rail: "transfer" | "bill",
): Promise<JobOutcome> {
  const providers = payoutProviders(deps, rail);
  for (let pass = 0; pass < providers.length * 3 + 3; pass++) {
    const snap = await deps.store.inWorkspace(ws, async (tx) => {
      const intent = await tx.lockIntent(intentId);
      if (intent === null) return null;
      const target = intent.payeeId === null ? null : await tx.payoutTarget(intent.payeeId);
      return { intent, target, attempts: await tx.attempts(intentId) };
    });
    if (snap === null || !PAYING.includes(snap.intent.status)) return DONE;
    const { intent, target, attempts } = snap;
    const last = attempts.at(-1);

    if (last?.status === "unknown") {
      // Never send again on a guess: ask the same provider by our reference.
      const p = providers.find((x) => x.id === last.providerId);
      const answer = p
        ? await ask(deps.timer, PAYOUT_DEADLINE_MS, () => p.get(last.idempotencyKey), validPayout)
        : UNKNOWN;
      if (answer.status === "succeeded" || answer.status === "reversed") {
        await settlePayout(deps, ws, intentId, last.attemptNo, answer, null);
        return DONE;
      }
      // "Not found" soon after sending may only mean the provider has not
      // recorded it yet: believe it only once the attempt is old enough.
      const settledLongEnough = deps.clock.now() - last.createdAt >= NOT_FOUND_TRUSTED_AFTER_MS;
      if (answer.status === "failed" && settledLongEnough) {
        await deps.store.inWorkspace(ws, async (tx) => {
          await tx.lockIntent(intentId);
          await tx.resolveAttempt(
            intentId,
            last.attemptNo,
            "failed",
            null,
            clip(answer.reason),
            null,
          );
        });
        // ADR 0009, 2.5: after an unknown, never a new attempt. Proven not
        // sent, the payment fails and the hold goes back to the wallet.
        await failPayout(
          deps,
          ws,
          intentId,
          "provider_failed",
          "The provider confirmed this payment was never made.",
        );
        return DONE;
      }
      await keepConfirming(deps, ws, intentId, last);
      return DONE;
    }

    if (target === null) {
      await failPayout(deps, ws, intentId, "payee_missing", "The saved payee could not be found.");
      return DONE;
    }
    const tried = new Set(attempts.map((a) => a.providerId));
    const next = await pickProvider(
      deps,
      providers.filter((p) => !tried.has(p.id)),
      intent.amount.minor,
    );
    if (next === null) {
      await failPayout(
        deps,
        ws,
        intentId,
        "provider_failed",
        "No provider could send this payment.",
      );
      return DONE;
    }
    const provider = providers.find((p) => p.id === next);
    if (provider === undefined) throw new Error(`provider ${next} vanished`);
    const attemptNo = (last?.attemptNo ?? 0) + 1;
    const key = attemptKey(intentId, attemptNo);
    const recorded = await deps.store.inWorkspace(ws, async (tx) => {
      const now = await tx.lockIntent(intentId);
      if (now === null || !PAYING.includes(now.status)) return false;
      if ((await tx.attempts(intentId)).length !== attempts.length) return false;
      await tx.insertAttempt(intentId, rail, next, attemptNo, key, deps.clock.now());
      return true;
    });
    if (!recorded) continue;

    const started = deps.clock.now();
    const result = await ask(
      deps.timer,
      PAYOUT_DEADLINE_MS,
      () =>
        provider.send(
          {
            reference: key,
            amount: intent.amount,
            narration: `ase ${intentId.slice(0, 8)}`,
            target,
          },
          key,
        ),
      validPayout,
    );
    const latency = Math.max(0, deps.clock.now() - started);
    await noteOutcome(deps, next, result);
    if (result.status === "succeeded" || result.status === "reversed") {
      await settlePayout(deps, ws, intentId, attemptNo, result, latency);
      return DONE;
    }
    if (result.status === "failed") {
      await deps.store.inWorkspace(ws, async (tx) => {
        await tx.lockIntent(intentId);
        await tx.resolveAttempt(intentId, attemptNo, "failed", null, clip(result.reason), latency);
      });
      // A refusal about the payment itself (a closed account, a wrong
      // number) is the same at every provider: stop here, and say so, so a
      // repeating payment knows not to try again (repeating rule 7).
      if (!result.retryable) {
        await failPayout(
          deps,
          ws,
          intentId,
          PAYOUT_REFUSED,
          clip(`The bank refused this payment: ${result.reason}`),
        );
        return DONE;
      }
    }
    // unknown: the next pass asks by reference, then waits.
  }
  throw new Error("payout execution did not settle within its pass limit");
}

// --- Entry points ------------------------------------------------------------

export function intentIdOf(payload: Readonly<Record<string, unknown>>): IntentId {
  const id = payload["intent_id"];
  if (typeof id !== "string" || !/^[0-9a-f-]{36}$/.test(id)) throw new BadJobError("no intent_id");
  return id as IntentId;
}

/** The execute_intent job: fund, then pay through the rail. */
export async function executeIntent(
  deps: ExecutionDeps,
  ws: WorkspaceId,
  intentId: IntentId,
): Promise<JobOutcome> {
  const intent = await deps.store.inWorkspace(ws, (tx) => fund(tx, intentId));
  if (intent === null) return DONE;
  if (intent.rail === "card")
    return intent.status === "funding" ? runCard(deps, ws, intentId) : DONE;
  return PAYING.includes(intent.status) ? runPayout(deps, ws, intentId, intent.rail) : DONE;
}

/** The confirm_payout job: ask again about an unknown transfer or bill. */
export async function confirmPayout(
  deps: ExecutionDeps,
  ws: WorkspaceId,
  intentId: IntentId,
): Promise<JobOutcome> {
  const intent = await deps.store.inWorkspace(ws, (tx) => tx.lockIntent(intentId));
  if (intent === null || intent.rail === "card" || !PAYING.includes(intent.status)) return DONE;
  return runPayout(deps, ws, intentId, intent.rail);
}

/** The sweep_card_attempt job: did an unknown card attempt produce a card after all? */
export async function sweepCardAttempt(
  deps: ExecutionDeps,
  ws: WorkspaceId,
  payload: Readonly<Record<string, unknown>>,
): Promise<JobOutcome> {
  const intentId = intentIdOf(payload);
  const attemptNo = payload["attempt_no"];
  const check = payload["check"];
  if (!Number.isSafeInteger(attemptNo) || !Number.isSafeInteger(check)) {
    throw new BadJobError("sweep needs attempt_no and check");
  }
  const attempt = await deps.store.inWorkspace(ws, async (tx) => {
    await tx.lockIntent(intentId);
    return (await tx.attempts(intentId)).find((a) => a.attemptNo === attemptNo) ?? null;
  });
  if (attempt === null || attempt.status !== "unknown") return DONE;
  const issuer = issuerFor(deps, attempt.providerId);
  const found = issuer
    ? await ask(
        deps.timer,
        CARD_DEADLINE_MS,
        () => issuer.findCard(attempt.idempotencyKey, CARD_DEADLINE_MS),
        validCard,
      )
    : UNKNOWN;
  if (found.status === "issued") {
    await cardIssued(deps, ws, intentId, attempt, found, null);
    return DONE;
  }
  await deps.store.inWorkspace(ws, async (tx) => {
    await tx.lockIntent(intentId);
    const now = (await tx.attempts(intentId)).find((a) => a.attemptNo === attemptNo);
    if (now?.status !== "unknown") return;
    if ((check as number) + 1 < SWEEP_DELAYS_MS.length) {
      await enqueueSweep(tx, deps, intentId, now, (check as number) + 1);
    } else if (found.status === "failed") {
      await tx.resolveAttempt(
        intentId,
        attemptNo as number,
        "failed",
        null,
        "no card for this key",
        null,
      );
    }
    // Still no answer at the last check: the attempt stays unknown, which is the truth.
  });
  return DONE;
}

function cardPayload(payload: Readonly<Record<string, unknown>>): {
  issuerId: ProviderId;
  cardRef: string;
} {
  const issuerId = payload["issuer_id"];
  const cardRef = payload["card_ref"];
  if (typeof issuerId !== "string" || typeof cardRef !== "string") {
    throw new BadJobError("needs issuer_id and card_ref");
  }
  return { issuerId: issuerId as ProviderId, cardRef };
}

/** The close_card job: close a surplus card, then record it closed. */
export async function closeCard(
  deps: ExecutionDeps,
  ws: WorkspaceId,
  payload: Readonly<Record<string, unknown>>,
): Promise<JobOutcome> {
  const { issuerId, cardRef } = cardPayload(payload);
  const issuer = issuerFor(deps, issuerId);
  if (issuer === undefined) throw new BadJobError(`unknown issuer ${issuerId}`);
  await issuer.closeCard(cardRef); // a throw retries the job
  await deps.store.inWorkspace(ws, async (tx) => {
    const existing = await tx.findCardByRef(issuerId, cardRef);
    if (existing !== null) {
      if (existing.status !== "closed") await tx.setCardStatus(existing.id, "closed");
      return;
    }
    const intentId = intentIdOf(payload);
    const mandateId = payload["mandate_id"];
    const merchant = payload["merchant"];
    const last4 = payload["last4"];
    const limit = payload["limit_minor"];
    const expiresAt = payload["expires_at"];
    if (
      typeof mandateId !== "string" ||
      typeof merchant !== "string" ||
      typeof last4 !== "string" ||
      typeof limit !== "string" ||
      !Number.isSafeInteger(expiresAt)
    ) {
      return; // closed at the issuer; nothing more we can record
    }
    await tx.insertCard({
      intentId,
      mandateId: mandateId as ExecIntent["mandateId"] & string,
      issuerId,
      cardRef,
      last4,
      kind: "single_use",
      merchant,
      limitMinor: BigInt(limit),
      status: "closed",
      expiresAt: expiresAt as Instant,
    });
  });
  return DONE;
}

/** The freeze_card job: a single-use card is frozen after its one approved charge. */
export async function freezeCard(
  deps: ExecutionDeps,
  ws: WorkspaceId,
  payload: Readonly<Record<string, unknown>>,
): Promise<JobOutcome> {
  const { issuerId, cardRef } = cardPayload(payload);
  const issuer = issuerFor(deps, issuerId);
  if (issuer === undefined) throw new BadJobError(`unknown issuer ${issuerId}`);
  await issuer.freezeCard(cardRef);
  await deps.store.inWorkspace(ws, async (tx) => {
    const card = await tx.findCardByRef(issuerId, cardRef);
    if (card !== null && card.status === "active") await tx.setCardStatus(card.id, "frozen");
  });
  return DONE;
}

/**
 * A job that kept failing is given up. Money safety first: a card can be
 * closed, so an unfinished card intent fails and releases its hold; a
 * payout with any attempt still unknown goes to a person, never back to
 * the wallet.
 */
export async function giveUp(
  deps: ExecutionDeps,
  ws: WorkspaceId,
  intentId: IntentId,
): Promise<void> {
  await deps.store.inWorkspace(ws, async (tx) => {
    const intent = await tx.lockIntent(intentId);
    if (intent === null) return;
    const attempts = await tx.attempts(intentId);
    const msg = "The worker could not finish this payment after repeated errors.";
    switch (intent.status) {
      case "approved":
        await tx.setStatus(intentId, "approved", "funding");
        await tx.setStatus(intentId, "funding", "failed");
        await tx.recordFailure(intentId, "job_dead", msg);
        return;
      case "funding": {
        const naira = holdAmount(intent);
        await tx.setStatus(intentId, "funding", "failed");
        if (naira !== null) await tx.post(releasePosting(naira));
        await tx.recordFailure(intentId, "job_dead", msg);
        const last = attempts.at(-1);
        if (intent.rail === "card" && last?.status === "unknown") {
          await enqueueSweep(tx, deps, intentId, last, 0);
        }
        return;
      }
      case "sending":
      case "confirming":
        if (attempts.some((a) => a.status !== "failed")) {
          if (intent.status === "sending") await tx.setStatus(intentId, "sending", "confirming");
          await tx.setStatus(intentId, "confirming", "needs_attention");
        } else if (await tx.setStatus(intentId, intent.status, "failed")) {
          await releasePayout(tx, intent);
        }
        await tx.recordFailure(intentId, "job_dead", msg);
        return;
      case "submitted":
      case "evaluating":
      case "blocked":
      case "awaiting_approval":
      case "rejected":
      case "expired":
      case "card_issued":
      case "settled":
      case "failed":
      case "voided":
      case "needs_attention":
        // Nothing in flight, or already final: nothing to give up.
        return;
    }
  });
}
