/**
 * Webhooks and settlement (ADR 0010).
 *
 * The rule: a webhook is a hint, the provider is the truth. A transfer or
 * bill webhook only makes the worker ask the provider now, through the same
 * code as the Unit 8 re-query. A card's capture, refund or closure cannot
 * be asked about one by one, so its signed event is the record; it is
 * applied only to a card we hold, within what that card allows.
 *
 * Three walls keep each effect on money to one, each enough on its own:
 *   1. webhook_events: one row per provider event; its work is queued only
 *      the first time, and `finishWebhook` lets a job apply it only once;
 *   2. settlement_events: one row per effect on money (`tx.settle`);
 *   3. the status guard: `setStatus(from, to)` moves only from `from`.
 */
import {
  capturePosting,
  instant,
  refundPosting,
  voidPosting,
  type AuthorisationAnswer,
  type ChargeRequest,
  type Instant,
  type IntentId,
  type ProviderId,
  type Rail,
  type RailEvent,
  type WorkspaceId,
} from "@ase/domain";
import {
  BadJobError,
  DONE,
  VOID_AFTER_EXPIRY_MS,
  confirmPayout,
  intentIdOf,
  reversePayoutIn,
  type ExecutionDeps,
  type JobOutcome,
} from "./execute";
import type {
  ExecIntent,
  ExecTransaction,
  RecordedWebhook,
  StoredCard,
  WebhookReceiver,
} from "./ports";

/** A webhook body larger than this is refused unread (ADR 0010, 2.3). */
export const MAX_WEBHOOK_BYTES = 64 * 1024;
/** An approved card with no capture after this long goes to a person (ADR 0010, A6). */
export const NO_CAPTURE_LIMIT_MS = 7 * 24 * 60 * 60_000;
/** A refund that arrived before its capture looks again after this long. */
export const REFUND_WAIT_MS = 60_000;

// --- Intake ------------------------------------------------------------------

/** Bytes `text` takes as UTF-8, counted without any platform API. */
export function utf8Length(text: string): number {
  let n = 0;
  for (const ch of text) {
    const c = ch.codePointAt(0) ?? 0;
    n += c < 0x80 ? 1 : c < 0x800 ? 2 : c < 0x10000 ? 3 : 4;
  }
  return n;
}

export type IntakeResult =
  | { readonly status: 413 | 401 | 404 }
  | { readonly status: 200; readonly recorded: RecordedWebhook; readonly readable: boolean };

/** The adapter that receives webhooks for `rail`/`providerId`, if any. */
export function receiverFor(
  deps: Pick<ExecutionDeps, "rails">,
  rail: string,
  providerId: string,
): WebhookReceiver | null {
  const list =
    rail === "card"
      ? deps.rails.issuers
      : rail === "transfer"
        ? deps.rails.transfers
        : rail === "bill"
          ? deps.rails.billers
          : [];
  return list.find((a) => a.id === providerId)?.webhooks ?? null;
}

/**
 * POST /v1/webhooks/:rail/:provider: check the size, then the signature
 * on the raw bytes, then read it, then store it and queue its work once.
 * The work happens in the worker.
 */
export async function receiveWebhook(
  deps: Pick<ExecutionDeps, "rails" | "store" | "clock"> & {
    /** SHA-256 of the body, hex: the key of an event we could not read. */
    readonly sha256Hex: (text: string) => string;
  },
  rail: string,
  providerId: string,
  rawBody: string,
  headers: Readonly<Record<string, string>>,
): Promise<IntakeResult> {
  if (utf8Length(rawBody) > MAX_WEBHOOK_BYTES) return { status: 413 };
  const receiver = receiverFor(deps, rail, providerId);
  if (receiver === null) return { status: 404 };
  let verified: boolean;
  try {
    verified = receiver.verify(rawBody, headers);
  } catch {
    verified = false;
  }
  if (!verified) return { status: 401 };
  let event: RailEvent | null;
  try {
    event = receiver.parse(rawBody);
  } catch {
    event = null;
  }
  const recorded = await deps.store.recordWebhook({
    providerId: providerId as ProviderId,
    rail: rail as Rail,
    event,
    fallbackKey: `body:${deps.sha256Hex(rawBody)}`,
    rawBody,
    receivedAt: deps.clock.now(),
  });
  return { status: 200, recorded, readable: event !== null };
}

// --- Applying a webhook ----------------------------------------------------------

/** The intent of `<intent id>:<attempt no>`, or null if the reference is not ours. */
export function intentOfReference(reference: string | null): IntentId | null {
  const m = reference === null ? null : /^([0-9a-f-]{36}):[0-9]{1,9}$/.exec(reference);
  return m?.[1] === undefined ? null : (m[1] as IntentId);
}

/**
 * Is this the payment's own card, rather than a surplus one from a failed
 * attempt? A surplus card is closed and never approved (every charge on it
 * is declined), so the payment's card is the one still open, or one with
 * an approved charge. Matching on the intent alone is not enough: a
 * surplus card's "closed" event would void a payment whose card still works.
 */
async function isPaymentCard(
  tx: ExecTransaction,
  card: StoredCard,
  intent: ExecIntent,
): Promise<boolean> {
  if (card.intentId !== intent.id || card.kind !== "single_use") return false;
  return card.status !== "closed" || (await tx.firstApproval(card.id)) !== null;
}

/** Send the intent to a person, recording why (one reason per intent). */
async function toPerson(
  tx: ExecTransaction,
  intent: ExecIntent,
  code: string,
  message: string,
): Promise<void> {
  if (intent.status !== "card_issued" && intent.status !== "settled") return;
  if (!(await tx.setStatus(intent.id, intent.status, "needs_attention"))) return;
  await tx.recordFailure(intent.id, code, message);
}

/** A capture: the merchant took the money. Once per card (ADR 0010, A2). */
async function applyCapture(
  tx: ExecTransaction,
  deps: ExecutionDeps,
  intent: ExecIntent,
  card: StoredCard,
  event: RailEvent,
): Promise<void> {
  const quote = intent.lockedQuote;
  const amount = event.amount;
  if (quote === null || amount === null || amount.currency !== "USD" || amount.minor <= 0n) {
    await toPerson(
      tx,
      intent,
      "capture_unreadable",
      "A capture arrived that could not be applied.",
    );
    return;
  }
  const captures = (await tx.settlements(intent.id)).filter((s) => s.kind === "card_capture");
  if (captures.some((s) => s.providerEventKey === event.eventKey)) return; // already applied
  if (intent.status === "settled" && captures.length > 0) {
    await toPerson(
      tx,
      intent,
      "second_capture",
      "A single-use card was captured a second time. The issuer moved the money; a person decides.",
    );
    return;
  }
  if (intent.status !== "card_issued") return;
  if (amount.minor > quote.buy.minor) {
    await toPerson(
      tx,
      intent,
      "capture_over_limit",
      "A capture above the card's limit arrived. Nothing was posted; the hold stays.",
    );
    return;
  }
  if (!(await tx.setStatus(intent.id, "card_issued", "settled"))) return;
  await tx.settle(
    {
      intentId: intent.id,
      kind: "card_capture",
      issuerId: card.issuerId,
      providerEventKey: event.eventKey,
      amount,
    },
    capturePosting(quote, amount),
  );
  if (card.status !== "closed") {
    await tx.enqueue(
      "close_card",
      { intent_id: intent.id, issuer_id: card.issuerId, card_ref: card.cardRef },
      deps.clock.now(),
    );
  }
}

/** A refund after a capture: new entries, never an edit. At most what was captured. */
async function applyRefund(
  tx: ExecTransaction,
  intent: ExecIntent,
  card: StoredCard,
  event: RailEvent,
): Promise<void> {
  const quote = intent.lockedQuote;
  const amount = event.amount;
  if (quote === null || amount === null || amount.currency !== "USD" || amount.minor <= 0n) return;
  const all = await tx.settlements(intent.id);
  if (all.some((s) => s.providerEventKey === event.eventKey)) return; // already applied
  const sum = (kind: string) =>
    all.filter((s) => s.kind === kind).reduce((n, s) => n + s.amount.minor, 0n);
  const captured = sum("card_capture");
  if (captured === 0n) {
    // The card stopped waiting for a capture (voided, or with a person):
    // money came back that we never paid out. A person looks.
    await toPerson(
      tx,
      intent,
      "refund_without_capture",
      "A refund arrived for a card with no capture. Nothing was posted.",
    );
    return;
  }
  if (sum("card_refund") + amount.minor > captured) {
    await toPerson(
      tx,
      intent,
      "refund_over_capture",
      "Refunds would add up to more than was captured. Nothing was posted.",
    );
    return;
  }
  await tx.settle(
    {
      intentId: intent.id,
      kind: "card_refund",
      issuerId: card.issuerId,
      providerEventKey: event.eventKey,
      amount,
    },
    refundPosting(quote, amount),
  );
}

/**
 * A card that can never be charged gets its money back: no approved charge,
 * and closed or past its expiry. One that was approved but never captured
 * waits, and after 7 days goes to a person. Returns when to look again.
 */
async function sweepCardIn(
  tx: ExecTransaction,
  intent: ExecIntent,
  now: Instant,
  closedAtIssuer: boolean,
): Promise<Instant | null> {
  if (intent.status !== "card_issued") return null;
  const quote = intent.lockedQuote;
  const cards = (await tx.cardsFor(intent.id)).filter((c) => c.kind === "single_use");
  // The payment's card is the one still open; if every card is closed, none
  // of them can spend any more.
  const card = cards.find((c) => c.status !== "closed") ?? cards[0];
  if (card === undefined || quote === null) return null;
  let approved: Instant | null = null;
  for (const c of cards) {
    const at = await tx.firstApproval(c.id);
    if (at !== null && (approved === null || at < approved)) approved = at;
  }
  if (approved === null) {
    const dead =
      closedAtIssuer || card.status === "closed" || now >= card.expiresAt + VOID_AFTER_EXPIRY_MS;
    if (!dead) return instant(card.expiresAt + VOID_AFTER_EXPIRY_MS);
    if (!(await tx.setStatus(intent.id, "card_issued", "voided"))) return null;
    await tx.settle(
      {
        intentId: intent.id,
        kind: "card_void",
        issuerId: null,
        providerEventKey: null,
        amount: quote.buy,
      },
      voidPosting(quote),
    );
    if (card.status !== "closed") {
      await tx.enqueue(
        "close_card",
        { intent_id: intent.id, issuer_id: card.issuerId, card_ref: card.cardRef },
        now,
      );
    }
    return null;
  }
  const deadline = approved + NO_CAPTURE_LIMIT_MS;
  if (now < deadline) return instant(deadline);
  await toPerson(
    tx,
    intent,
    "no_capture_after_seven_days",
    "A charge was approved but never captured after 7 days. The hold stays; a person decides.",
  );
  return null;
}

/** The sweep_card job. */
export async function sweepCard(
  deps: ExecutionDeps,
  ws: WorkspaceId,
  payload: Readonly<Record<string, unknown>>,
): Promise<JobOutcome> {
  const intentId = intentIdOf(payload);
  await deps.store.inWorkspace(ws, async (tx) => {
    const intent = await tx.lockIntent(intentId);
    if (intent === null) return;
    const next = await sweepCardIn(tx, intent, deps.clock.now(), false);
    if (next !== null) await tx.enqueue("sweep_card", { intent_id: intentId }, next);
  });
  return DONE;
}

/** The apply_webhook job. */
export async function applyWebhook(
  deps: ExecutionDeps,
  ws: WorkspaceId,
  payload: Readonly<Record<string, unknown>>,
): Promise<JobOutcome> {
  const id = payload["webhook_id"];
  if (typeof id !== "string") throw new BadJobError("apply_webhook needs webhook_id");

  // Payouts: the event is only a hint to ask the provider. In flight, the
  // hint is marked applied first: the re-query timetable asks anyway, so a
  // crash between only costs speed. Once settled nothing else would ask, so
  // the hint stays queued until the provider gives a definite answer.
  const payout = await deps.store.inWorkspace(ws, async (tx) => {
    const hook = await tx.webhook(id);
    if (hook === null || hook.state !== "queued" || hook.event === null) return null;
    const event = hook.event;
    if (event.kind !== "payout_update") return { card: true as const };
    const intentId = intentOfReference(event.reference);
    const intent = intentId === null ? null : await tx.lockIntent(intentId);
    if (intent !== null && intent.rail !== "card" && intent.status === "settled") {
      return { card: false as const, settled: true, intentId: intent.id };
    }
    if (!(await tx.finishWebhook(id))) return null;
    return { card: false as const, settled: false, intentId };
  });
  if (payout === null) return DONE;
  if (!payout.card) {
    if (payout.intentId === null) return DONE;
    if (payout.settled) await checkReversal(deps, ws, id, payout.intentId);
    else await confirmPayout(deps, ws, payout.intentId);
    return DONE;
  }

  // Cards: the event is the record, applied with the webhook's own state change.
  const wait = await deps.store.inWorkspace(ws, async (tx) => {
    const hook = await tx.webhook(id);
    if (hook === null || hook.state !== "queued" || hook.event === null) return false;
    const event = hook.event;
    const card =
      event.cardRef === null ? null : await tx.findCardByRef(hook.providerId, event.cardRef);
    const intent = card === null ? null : await tx.lockIntent(card.intentId);
    // Webhooks arrive in any order. A refund that beats its capture waits
    // (unapplied) until the capture lands, or the card stops waiting for one.
    if (
      event.kind === "card_refund" &&
      card !== null &&
      intent?.status === "card_issued" &&
      (await isPaymentCard(tx, card, intent))
    ) {
      return true;
    }
    if (!(await tx.finishWebhook(id))) return false;
    if (card === null || intent === null) return false; // matched by reference, so this does not happen
    if (intent.rail !== "card") return false;
    if (!(await isPaymentCard(tx, card, intent))) {
      // A surplus card closing is expected. Money moving on one is not:
      // every charge on it was declined, so a person looks.
      if (event.kind === "card_capture" || event.kind === "card_refund") {
        await toPerson(
          tx,
          intent,
          "surplus_card_moved_money",
          "Money moved on a card that was never the payment's card. Nothing was posted.",
        );
      }
      return false;
    }
    switch (event.kind) {
      case "card_capture":
        await applyCapture(tx, deps, intent, card, event);
        return false;
      case "card_refund":
        await applyRefund(tx, intent, card, event);
        return false;
      case "card_closed": {
        const next = await sweepCardIn(tx, intent, deps.clock.now(), true);
        if (next !== null) await tx.enqueue("sweep_card", { intent_id: intent.id }, next);
        return false;
      }
      case "payout_update":
        return false;
    }
  });
  return wait ? { kind: "retry", at: instant(deps.clock.now() + REFUND_WAIT_MS) } : DONE;
}

/**
 * A hint about a settled payout: ask the provider whether it came back. A
 * reversal is posted in the same transaction that marks the hint applied.
 * No answer throws, so the job asks again with backoff (and after the
 * worker's last try, the dead job is there for a person to see).
 */
async function checkReversal(
  deps: ExecutionDeps,
  ws: WorkspaceId,
  webhookId: string,
  intentId: IntentId,
): Promise<void> {
  const snap = await deps.store.inWorkspace(ws, async (tx) => {
    const intent = await tx.lockIntent(intentId);
    const winner = (await tx.attempts(intentId)).find((a) => a.status === "succeeded");
    return intent === null ? null : { intent, winner };
  });
  const winner = snap?.winner;
  const rail = snap?.intent.rail;
  const provider =
    winner === undefined
      ? undefined
      : rail === "transfer"
        ? deps.rails.transfers.find((t) => t.id === winner.providerId)
        : rail === "bill"
          ? deps.rails.billers.find((b) => b.id === winner.providerId)
          : undefined;
  if (winner === undefined || provider === undefined) {
    await deps.store.inWorkspace(ws, (tx) => tx.finishWebhook(webhookId));
    return;
  }
  const answer = await Promise.race([
    ("getTransfer" in provider
      ? provider.getTransfer(winner.idempotencyKey, 10_000)
      : provider.getBill(winner.idempotencyKey, 10_000)
    ).catch(() => null),
    deps.timer.after(10_250).elapsed.then(() => null),
  ]);
  const status = answer?.status;
  if (status !== "succeeded" && status !== "reversed" && status !== "failed") {
    throw new Error("no answer about a settled payout; asking again");
  }
  await deps.store.inWorkspace(ws, async (tx) => {
    if (!(await tx.finishWebhook(webhookId))) return;
    if (status !== "reversed") return;
    const intent = await tx.lockIntent(intentId);
    if (intent !== null) await reversePayoutIn(tx, intent);
  });
}

// --- Card authorisation over HTTP ----------------------------------------------

export interface AuthorisationRequest {
  readonly issuerId: ProviderId;
  /** The issuer's id for this request; a replay carries the same one. */
  readonly requestId: string;
  readonly cardRef: string;
  readonly charge: ChargeRequest;
}

/**
 * POST /v1/webhooks/card/:issuer/authorise. A replayed request returns the
 * answer already recorded, never a second decision. Anything we cannot
 * check is a decline.
 */
export async function authoriseRequest(
  deps: Pick<ExecutionDeps, "store" | "clock">,
  decide: (
    tx: ExecTransaction,
    card: StoredCard,
    charge: ChargeRequest,
    now: Instant,
  ) => Promise<AuthorisationAnswer>,
  req: AuthorisationRequest,
): Promise<AuthorisationAnswer> {
  const decline: AuthorisationAnswer = { outcome: "decline", reason: "card_not_active" };
  const ws = await deps.store.cardWorkspace(req.issuerId, req.cardRef);
  if (ws === null) return decline;
  const once = () =>
    deps.store.inWorkspace(ws, async (tx) => {
      const card = await tx.findCardByRef(req.issuerId, req.cardRef);
      if (card === null) return decline;
      const before = await tx.findAuthorisation(card.id, req.requestId);
      if (before !== null) return before;
      if (req.charge.currency !== "USD" || req.charge.amountMinor <= 0n) {
        return { outcome: "decline", reason: "bad_amount" } as const;
      }
      const now = deps.clock.now();
      const answer = await decide(tx, card, req.charge, now);
      await tx.recordAuthorisation(card, req.charge, answer, now, req.requestId);
      return answer;
    });
  try {
    return await once();
  } catch {
    // Two copies at once: one recorded first; the second reads its answer.
    return once().catch(() => decline);
  }
}
