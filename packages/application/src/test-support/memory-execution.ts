/* eslint-disable @typescript-eslint/require-await -- in-memory test double: methods stay async to match the Promise ports and so a thrown constraint error becomes a rejection, as it would from Postgres. */
/**
 * An in-memory ExecutionStore and RailHealthStore, for use-case tests and
 * the chaos runs. It copies the database's rules from migrations 0006 and
 * 0013 (attempt guards, one live card, one success, append-only failures,
 * the transitions), so a test that passes here is held to the same rules
 * as Postgres. Transactions run one at a time and roll back on a throw.
 */
import {
  CLOSED,
  Money,
  canTransition,
  isReceiptStatus,
  p95,
  receiptHashInput,
  type AuthorisationAnswer,
  type BreakerState,
  type CardStatus,
  type ChargeRequest,
  type Instant,
  type IntentId,
  type IntentStatus,
  type MandateId,
  type PayeeId,
  type Posting,
  type ProviderId,
  type Rail,
  type RailEvent,
  type ReceiptFacts,
  type SealedEntry,
  type WorkspaceId,
} from "@ase/domain";
import type { ChainSnapshot, ReceiptStore, ReceiptTransaction } from "../receipts/ports";
import type {
  ExecIntent,
  ExecTransaction,
  ExecutionStore,
  Job,
  JobKind,
  NewCard,
  PayoutTarget,
  ProviderCounts,
  RailHealthStore,
  SettlementKind,
  StoredAttempt,
  StoredCard,
  StoredSettlement,
  StoredWebhook,
} from "../rails/ports";

export interface MemIntent {
  id: string;
  workspaceId: string;
  mandateId: string | null;
  rail: Rail;
  status: IntentStatus;
  amountMinor: bigint;
  currency: "NGN" | "USD";
  merchant: string | null;
  payeeId: string | null;
  task: string;
  /** Locked quote, card intents only. */
  quote: { sellMinor: bigint; buyMinor: bigint; rateMicro: bigint } | null;
}

export interface MemAttempt {
  workspaceId: string;
  intentId: string;
  rail: Rail;
  providerId: string;
  attemptNo: number;
  key: string;
  status: "succeeded" | "failed" | "unknown";
  providerRef: string | null;
  error: string | null;
  latencyMs: number | null;
  createdAt: number;
  seq: number;
}

type Mutable<T> = { -readonly [K in keyof T]: T[K] };

export interface MemCard extends Mutable<
  Omit<StoredCard, "intentId" | "mandateId" | "issuerId" | "expiresAt">
> {
  workspaceId: string;
  intentId: string;
  mandateId: string;
  issuerId: string;
  expiresAt: number;
}

export interface MemJob {
  id: string;
  workspaceId: string;
  kind: string;
  payload: Record<string, unknown>;
  status: "pending" | "done" | "dead";
  runAfter: number;
  attempts: number;
}

export interface MemEntry {
  workspaceId: string;
  txn: number;
  kind: string;
  currency: "NGN" | "USD";
  minor: bigint;
}

export interface MemSettlement {
  workspaceId: string;
  intentId: string;
  kind: SettlementKind;
  issuerId: string | null;
  providerEventKey: string | null;
  amountMinor: bigint;
  currency: "NGN" | "USD";
  txn: number;
}

export interface MemWebhook {
  id: string;
  providerId: string;
  rail: Rail;
  eventKey: string;
  workspaceId: string | null;
  event: RailEvent | null;
  state: StoredWebhook["state"];
  receivedAt: number;
}

export interface ExecState {
  intents: MemIntent[];
  attempts: MemAttempt[];
  cards: MemCard[];
  failures: { workspaceId: string; intentId: string; code: string; message: string }[];
  entries: MemEntry[];
  jobs: MemJob[];
  authorisations: {
    cardId: string;
    amountMinor: bigint;
    outcome: string;
    reason: string | null;
    requestId: string | null;
    at: number;
  }[];
  settlements: MemSettlement[];
  webhooks: MemWebhook[];
  payees: { id: string; workspaceId: string; target: PayoutTarget }[];
  revokedMandates: string[];
  /** The receipt chain (migration 0017), every workspace's entries. */
  receipts: SealedEntry[];
  seq: number;
}

export function execState(): ExecState {
  return {
    intents: [],
    attempts: [],
    cards: [],
    failures: [],
    entries: [],
    jobs: [],
    authorisations: [],
    settlements: [],
    webhooks: [],
    payees: [],
    revokedMandates: [],
    receipts: [],
    seq: 0,
  };
}

/** A deep copy of plain data (objects, arrays, primitives, bigint): the transaction's draft. */
function clone<T>(value: T): T {
  if (Array.isArray(value)) return value.map((v: unknown) => clone(v)) as T;
  if (value !== null && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value)) out[k] = clone(v);
    return out as T;
  }
  return value;
}

/** A database rule refused the write; the transaction rolls back. */
export class ConstraintError extends Error {}

const refuse = (message: string): never => {
  throw new ConstraintError(message);
};

/** Serialises async sections, like the row locks every transaction takes. */
class Mutex {
  private tail: Promise<void> = Promise.resolve();
  run<T>(fn: () => Promise<T>): Promise<T> {
    const result = this.tail.then(fn);
    this.tail = result.then(
      () => undefined,
      () => undefined,
    );
    return result;
  }
}

/**
 * The three walls against a double effect (ADR 0010, 2.4). Each is on
 * unless a test turns it off to prove the replay test can fail.
 */
export interface Walls {
  /** webhook_events: one row per event, its work queued and applied once. */
  readonly webhooks: boolean;
  /** settlement_events: one row per effect on money. */
  readonly settlements: boolean;
  /** The status guard: a move happens only from the status it expects. */
  readonly status: boolean;
}

export interface MemoryExecutionOptions {
  /** Called after each committed transaction; throw from it to simulate a crash. */
  readonly afterCommit?: () => void;
  /** Which walls stand; all by default. Read on every call, so a test can change it. */
  readonly walls?: () => Walls;
  /**
   * Queue seal_receipt jobs as migration 0017's triggers do, and check each
   * appended entry's hash with this function. Off unless given.
   */
  readonly receipts?: { readonly sha256Hex: (text: string) => string };
}

/** Memory intents do not record their agent; every receipt names this one. */
export const MEMORY_AGENT = "memory-agent";

const ALL_WALLS: Walls = { webhooks: true, settlements: true, status: true };
/** Statuses a stale read keeps returning while the status wall is down. */
const STALE_STATUSES: ReadonlySet<string> = new Set([
  "sending",
  "confirming",
  "card_issued",
  "settled",
]);

export interface MemoryExecution {
  readonly state: ExecState;
  readonly store: ExecutionStore;
  readonly health: RailHealthStore;
  /** The receipt chain over the same state and locks (needs the `receipts` option). */
  readonly receipts: ReceiptStore;
  /** Approve an intent the way the trigger does: status `approved` plus its job. */
  approve(intent: Omit<MemIntent, "status">, now: Instant): void;
  topUp(workspaceId: string, naira: bigint): void;
  balance(workspaceId: string, kind: string, currency: "NGN" | "USD"): bigint;
}

const exec = (i: MemIntent): ExecIntent =>
  Object.freeze({
    id: i.id as IntentId,
    workspaceId: i.workspaceId as WorkspaceId,
    mandateId: i.mandateId as MandateId | null,
    rail: i.rail,
    status: i.status,
    amount: Money.of(i.amountMinor, i.currency),
    merchant: i.merchant,
    payeeId: i.payeeId as PayeeId | null,
    task: i.task,
    lockedQuote:
      i.quote === null
        ? null
        : {
            sell: Money.of(i.quote.sellMinor, "NGN"),
            buy: Money.of(i.quote.buyMinor, "USD"),
            rateMicro: i.quote.rateMicro,
          },
  });

const attemptOut = (a: MemAttempt): StoredAttempt =>
  Object.freeze({
    attemptNo: a.attemptNo,
    providerId: a.providerId as ProviderId,
    idempotencyKey: a.key,
    status: a.status,
    providerRef: a.providerRef,
    createdAt: a.createdAt as Instant,
  });

const cardOut = (c: MemCard): StoredCard =>
  Object.freeze({
    ...c,
    intentId: c.intentId as IntentId,
    mandateId: c.mandateId as MandateId,
    issuerId: c.issuerId as ProviderId,
    expiresAt: c.expiresAt as Instant,
  });

export function memoryExecution(options: MemoryExecutionOptions = {}): MemoryExecution {
  let state = execState();
  const walls = (): Walls => options.walls?.() ?? ALL_WALLS;
  /**
   * With the status wall down, the code no longer sees that a payment has
   * moved on: it reads each intent's status as it was when the wall fell.
   */
  const frozen = new Map<string, IntentStatus>();
  const lock = new Mutex();
  const breakerLock = new Mutex();
  // Outside the transactional state: breakers change in their own short transactions.
  const breakers: Record<string, BreakerState> = {};
  let jobSeq = 0;
  let hookSeq = 0;
  /** The latest time the worker has told the store, for webhook ages. */
  let lastNow = 0;

  const holder = {
    get state() {
      return state;
    },
  };

  function txFor(s: ExecState, ws: string): ExecTransaction {
    const intent = (id: string) => s.intents.find((i) => i.id === id && i.workspaceId === ws);
    const sorted = (id: string) =>
      s.attempts
        .filter((a) => a.intentId === id && a.workspaceId === ws)
        .sort((a, b) => a.attemptNo - b.attemptNo);
    function postIn(posting: Posting): number {
      const txn = ++s.seq;
      const sums = new Map<string, bigint>();
      for (const leg of posting) {
        if (leg.amount.minor === 0n) refuse("zero ledger entry");
        sums.set(leg.amount.currency, (sums.get(leg.amount.currency) ?? 0n) + leg.amount.minor);
        s.entries.push({
          workspaceId: ws,
          txn,
          kind: leg.kind,
          currency: leg.amount.currency,
          minor: leg.amount.minor,
        });
      }
      for (const v of sums.values())
        if (v !== 0n) refuse("ledger transaction does not sum to zero");
      return txn;
    }

    return {
      async lockIntent(id) {
        const i = intent(id);
        if (i === undefined) return null;
        if (walls().status) {
          frozen.delete(id);
          return exec(i);
        }
        // The guard is down: a racing worker read the status before another
        // committed. Simulated where it matters for money: once a payment is
        // read as paying, issued or settled, later readers see that same
        // status, so every settlement path can run again.
        const seen = frozen.get(id);
        if (seen !== undefined) return exec({ ...i, status: seen });
        if (STALE_STATUSES.has(i.status)) frozen.set(id, i.status);
        return exec(i);
      },
      async lockWallet() {},
      async balance(kind, currency) {
        return s.entries
          .filter((e) => e.workspaceId === ws && e.kind === kind && e.currency === currency)
          .reduce((sum, e) => sum + e.minor, 0n);
      },
      async post(posting: Posting) {
        postIn(posting);
      },
      async settle(settlement, posting) {
        const once = settlement.providerEventKey === null;
        const dup = s.settlements.some((x) =>
          once
            ? x.intentId === settlement.intentId && x.kind === settlement.kind
            : x.issuerId === settlement.issuerId &&
              x.providerEventKey === settlement.providerEventKey,
        );
        if (dup && walls().settlements) return false;
        if (
          settlement.kind === "card_capture" &&
          walls().settlements &&
          s.settlements.some((x) => x.intentId === settlement.intentId && x.kind === "card_capture")
        ) {
          refuse("settlement_events_one_capture_idx");
        }
        const txn = postIn(posting);
        s.settlements.push({
          workspaceId: ws,
          intentId: settlement.intentId,
          kind: settlement.kind,
          issuerId: settlement.issuerId,
          providerEventKey: settlement.providerEventKey,
          amountMinor: settlement.amount.minor,
          currency: settlement.amount.currency,
          txn,
        });
        seal(s, ws, settlement.intentId);
        return true;
      },
      async settlements(id) {
        if (!walls().settlements) return [];
        return s.settlements
          .filter((x) => x.workspaceId === ws && x.intentId === id)
          .map((x): StoredSettlement => ({
            intentId: x.intentId as IntentId,
            kind: x.kind,
            issuerId: x.issuerId as ProviderId | null,
            providerEventKey: x.providerEventKey,
            amount: Money.of(x.amountMinor, x.currency),
          }));
      },
      async webhook(id) {
        const w = s.webhooks.find((x) => x.id === id && x.workspaceId === ws);
        if (w === undefined) return null;
        return {
          id: w.id,
          providerId: w.providerId as ProviderId,
          rail: w.rail,
          state: walls().webhooks ? w.state : "queued",
          event: w.event,
        };
      },
      async finishWebhook(id) {
        const w = s.webhooks.find((x) => x.id === id && x.workspaceId === ws);
        if (w === undefined) return false;
        if (w.state !== "queued" && walls().webhooks) return false;
        w.state = "applied";
        return true;
      },
      async cardsFor(id) {
        return s.cards
          .filter((c) => c.workspaceId === ws && c.intentId === id)
          .reverse()
          .map(cardOut);
      },
      async firstApproval(cardId) {
        const first = s.authorisations.find((a) => a.cardId === cardId && a.outcome === "approve");
        return first === undefined ? null : (first.at as Instant);
      },
      async findAuthorisation(cardId, requestId) {
        const a = s.authorisations.find((x) => x.cardId === cardId && x.requestId === requestId);
        if (a === undefined) return null;
        return a.outcome === "approve"
          ? { outcome: "approve" }
          : ({ outcome: "decline", reason: a.reason } as AuthorisationAnswer);
      },
      async setStatus(id, from, to) {
        const i = intent(id);
        if (i === undefined) return false;
        if (!walls().status) {
          // The guard is down: the move "succeeds" whatever the status was.
          if (canTransition(i.status, to) && i.status !== to) {
            i.status = to;
            sealOnStatus(s, ws, id, to);
          }
          return true;
        }
        if (i.status !== from) return false;
        if (!canTransition(from, to)) refuse(`spend intent cannot go from ${from} to ${to}`);
        i.status = to;
        if (to === "approved") enqueueIn(s, ws, "execute_intent", { intent_id: id }, 0);
        sealOnStatus(s, ws, id, to);
        return true;
      },
      async attempts(id) {
        return sorted(id).map(attemptOut);
      },
      async insertAttempt(id, rail, providerId, attemptNo, key, at) {
        const i = intent(id) ?? refuse("a rail attempt needs its intent");
        if (rail !== i.rail) refuse(`a ${rail} attempt for a ${i.rail} intent`);
        if (i.status !== "funding" && i.status !== "sending") {
          refuse(`no rail attempt while the intent is ${i.status}`);
        }
        const existing = sorted(id);
        if (existing.some((a) => a.attemptNo === attemptNo)) refuse("duplicate attempt_no");
        if (existing.some((a) => a.status === "succeeded"))
          refuse("already has a successful attempt");
        if (
          (rail === "transfer" || rail === "bill") &&
          existing.some((a) => a.status === "unknown")
        ) {
          refuse("an unknown payout is asked about, never sent again");
        }
        s.attempts.push({
          workspaceId: ws,
          intentId: id,
          rail,
          providerId,
          attemptNo,
          key,
          status: "unknown",
          providerRef: null,
          error: null,
          latencyMs: null,
          createdAt: at,
          seq: ++s.seq,
        });
        seal(s, ws, id);
      },
      async resolveAttempt(id, attemptNo, status, providerRef, error, latencyMs) {
        const a = sorted(id).find((x) => x.attemptNo === attemptNo);
        if (a === undefined || a.status !== "unknown") return false;
        if (status === "succeeded" && sorted(id).some((x) => x.status === "succeeded")) {
          refuse("rail_attempts_one_succeeded_idx");
        }
        a.status = status;
        a.providerRef = providerRef;
        a.error = error;
        a.latencyMs = latencyMs;
        seal(s, ws, id);
        return true;
      },
      async liveCard(id) {
        const c = s.cards.find(
          (x) =>
            x.workspaceId === ws &&
            x.intentId === id &&
            x.kind === "single_use" &&
            x.status === "active",
        );
        return c === undefined ? null : cardOut(c);
      },
      async findCardByRef(issuerId, cardRef) {
        const c = s.cards.find(
          (x) => x.workspaceId === ws && x.issuerId === issuerId && x.cardRef === cardRef,
        );
        return c === undefined ? null : cardOut(c);
      },
      async insertCard(card: NewCard) {
        if (s.cards.some((x) => x.issuerId === card.issuerId && x.cardRef === card.cardRef)) {
          refuse("cards_issuer_id_issuer_card_ref_key");
        }
        if (
          card.status === "active" &&
          s.cards.some(
            (x) => x.intentId === card.intentId && x.kind === "single_use" && x.status === "active",
          )
        ) {
          return false;
        }
        if (!/^[0-9]{4}$/.test(card.last4)) refuse("last4");
        s.cards.push({ ...card, id: `card-${++s.seq}`, workspaceId: ws });
        seal(s, ws, card.intentId);
        return true;
      },
      async setCardStatus(cardId, status: CardStatus) {
        const c = s.cards.find((x) => x.id === cardId && x.workspaceId === ws);
        if (c === undefined) return;
        if (c.status === "closed" && status !== "closed") refuse("a closed card stays closed");
        if (c.status !== status) seal(s, ws, c.intentId);
        c.status = status;
      },
      async recordFailure(id, code, message) {
        if (!/^[a-z_]{1,64}$/.test(code)) refuse("intent_failures_code_check");
        if (s.failures.some((f) => f.intentId === id)) refuse("intent_failures_intent_id_key");
        s.failures.push({ workspaceId: ws, intentId: id, code, message });
      },
      async payoutTarget(payeeId) {
        return s.payees.find((p) => p.id === payeeId && p.workspaceId === ws)?.target ?? null;
      },
      async enqueue(kind: JobKind, payload, runAfter) {
        enqueueIn(s, ws, kind, payload, runAfter);
      },
      async finishJob(jobId, status) {
        const j = s.jobs.find((x) => x.id === jobId && x.workspaceId === ws);
        if (j !== undefined) j.status = status;
      },
      async retryJob(jobId, runAfter) {
        const j = s.jobs.find((x) => x.id === jobId && x.workspaceId === ws);
        if (j !== undefined) j.runAfter = runAfter;
      },
      async approvedCharges(cardId) {
        return s.authorisations.filter((a) => a.cardId === cardId && a.outcome === "approve")
          .length;
      },
      async mandateRevoked(mandateId) {
        return s.revokedMandates.includes(mandateId);
      },
      async recordAuthorisation(
        card: StoredCard,
        charge: ChargeRequest,
        answer: AuthorisationAnswer,
        at,
        requestId,
      ) {
        if (
          requestId !== undefined &&
          s.authorisations.some((a) => a.cardId === card.id && a.requestId === requestId)
        ) {
          refuse("card_authorisations_request_idx");
        }
        s.authorisations.push({
          cardId: card.id,
          amountMinor: charge.amountMinor,
          outcome: answer.outcome,
          reason: answer.outcome === "decline" ? answer.reason : null,
          requestId: requestId ?? null,
          at,
        });
      },
    };
  }

  /** Migration 0017's triggers: every change a receipt records queues a seal job. */
  function seal(s: ExecState, ws: string, intentId: string) {
    if (options.receipts !== undefined)
      enqueueIn(s, ws, "seal_receipt", { intent_id: intentId }, 0);
  }
  function sealOnStatus(s: ExecState, ws: string, intentId: string, to: IntentStatus) {
    if (isReceiptStatus(to) || to === "needs_attention") seal(s, ws, intentId);
  }

  function enqueueIn(
    s: ExecState,
    ws: string,
    kind: string,
    payload: Record<string, unknown>,
    runAfter: number,
  ) {
    if (
      kind === "execute_intent" &&
      s.jobs.some(
        (j) => j.kind === "execute_intent" && j.payload["intent_id"] === payload["intent_id"],
      )
    ) {
      return; // one execution job per intent, as the unique index
    }
    s.jobs.push({
      id: `job-${++jobSeq}`,
      workspaceId: ws,
      kind,
      payload: { ...payload },
      status: "pending",
      runAfter,
      attempts: 0,
    });
  }

  const store: ExecutionStore = {
    inWorkspace<T>(workspaceId: WorkspaceId, fn: (tx: ExecTransaction) => Promise<T>): Promise<T> {
      return lock.run(async () => {
        const draft = clone(state);
        const result = await fn(txFor(draft, workspaceId));
        state = draft; // commit
        options.afterCommit?.();
        return result;
      });
    },
    claimJobs(limit, leaseMs, now) {
      return lock.run(async () => {
        lastNow = Math.max(lastNow, now);
        const due = state.jobs
          .filter((j) => j.status === "pending" && j.runAfter <= now)
          .sort((a, b) => a.runAfter - b.runAfter || (a.id < b.id ? -1 : 1))
          .slice(0, limit);
        for (const j of due) {
          j.runAfter = now + leaseMs;
          j.attempts += 1;
        }
        return due.map((j): Job =>
          Object.freeze({
            id: j.id,
            workspaceId: j.workspaceId as WorkspaceId,
            kind: j.kind,
            payload: { ...j.payload },
            attempts: j.attempts,
          }),
        );
      });
    },
    recordWebhook(incoming) {
      return lock.run(async () => {
        const key = incoming.event?.eventKey ?? incoming.fallbackKey;
        const existing = state.webhooks.find(
          (w) => w.providerId === incoming.providerId && w.eventKey === key,
        );
        if (existing !== undefined && walls().webhooks) {
          return {
            id: existing.id,
            isNew: false,
            workspaceId: existing.workspaceId as WorkspaceId | null,
          };
        }
        const ws =
          incoming.event === null
            ? null
            : workspaceOf(state, incoming.providerId, incoming.rail, incoming.event);
        const id = `hook-${++hookSeq}`;
        state.webhooks.push({
          id,
          providerId: incoming.providerId,
          rail: incoming.rail,
          eventKey: key,
          workspaceId: ws,
          event: incoming.event,
          state: incoming.event === null ? "unreadable" : "queued",
          receivedAt: incoming.receivedAt,
        });
        if (ws !== null) {
          enqueueIn(state, ws, "apply_webhook", { webhook_id: id }, incoming.receivedAt);
        }
        return { id, isNew: true, workspaceId: ws as WorkspaceId | null };
      });
    },
    matchWebhooks(now) {
      return lock.run(async () => {
        lastNow = Math.max(lastNow, now);
        let matched = 0;
        let unmatched = 0;
        for (const w of state.webhooks) {
          if (w.state !== "queued" || w.workspaceId !== null || w.event === null) continue;
          const ws = workspaceOf(state, w.providerId, w.rail, w.event);
          if (ws !== null) {
            w.workspaceId = ws;
            enqueueIn(state, ws, "apply_webhook", { webhook_id: w.id }, now);
            matched += 1;
          } else if (w.receivedAt < now - 3_600_000) {
            w.state = "unmatched";
            unmatched += 1;
          }
        }
        return { matched, unmatched };
      });
    },
    cardWorkspace(issuerId, cardRef) {
      return lock.run(async () => {
        const c = state.cards.find((x) => x.issuerId === issuerId && x.cardRef === cardRef);
        return c === undefined ? null : (c.workspaceId as WorkspaceId);
      });
    },
  };

  // --- Receipts (migration 0017) ----------------------------------------------

  const iso = (ms: number) => new Date(ms).toISOString();

  /** What a receipt says about a memory intent. Fields memory does not hold are fixed stand-ins. */
  function factsIn(s: ExecState, ws: string, intentId: string): ReceiptFacts | null {
    const i = s.intents.find((x) => x.id === intentId && x.workspaceId === ws);
    if (i === undefined) return null;
    const settlements = s.settlements.filter(
      (x) => x.workspaceId === ws && x.intentId === intentId,
    );
    return {
      intent: {
        id: i.id,
        agentId: MEMORY_AGENT,
        mandateId: i.mandateId ?? "none",
        mandateVersion: 1,
        rail: i.rail,
        origin: "agent",
        amountMinor: i.amountMinor,
        currency: i.currency,
        merchant: i.merchant,
        task: i.task,
        reason: "memory",
        submittedAt: iso(0),
      },
      payee: null,
      decisions: [],
      fx:
        i.quote === null
          ? null
          : {
              quoteId: `quote-${i.id}`,
              rateMicro: i.quote.rateMicro,
              sellMinor: i.quote.sellMinor,
              buyMinor: i.quote.buyMinor,
              lockedAt: null,
            },
      attempts: s.attempts
        .filter((a) => a.workspaceId === ws && a.intentId === intentId)
        .sort((a, b) => a.attemptNo - b.attemptNo)
        .map((a) => ({
          attemptNo: a.attemptNo,
          provider: a.providerId,
          providerRef: a.providerRef,
          status: a.status,
        })),
      cards: s.cards
        .filter((c) => c.workspaceId === ws && c.intentId === intentId)
        .map((c) => ({
          issuer: c.issuerId,
          last4: c.last4,
          limitMinor: c.limitMinor,
          status: c.status,
        })),
      settlements: settlements.map((x) => ({
        kind: x.kind,
        amountMinor: x.amountMinor,
        currency: x.currency,
        at: iso(x.txn),
      })),
      ledgerTransactions: settlements.map((x) => `txn-${x.txn}`),
      status: i.status,
    };
  }

  const chainOf = (s: ExecState, ws: string) =>
    s.receipts.filter((e) => e.workspaceId === ws).sort((a, b) => (a.seq < b.seq ? -1 : 1));

  function receiptTx(s: ExecState, ws: string): ReceiptTransaction {
    return {
      async lockChain() {},
      async facts(intentId) {
        return factsIn(s, ws, intentId);
      },
      async entriesFor(intentId) {
        return chainOf(s, ws).filter((e) => e.intentId === intentId);
      },
      async head() {
        const last = chainOf(s, ws).at(-1);
        return last === undefined ? null : { seq: last.seq, hash: last.hash };
      },
      async append(entry) {
        // The link trigger and constraints of migration 0017.
        if (entry.workspaceId !== ws) refuse("receipts row-level security");
        const head = chainOf(s, ws).at(-1);
        if (entry.seq !== (head?.seq ?? 0n) + 1n) refuse("receipt seq does not follow");
        if (entry.prevHash !== (head?.hash ?? null)) refuse("receipt prev_hash");
        const sha = options.receipts?.sha256Hex;
        if (sha !== undefined && sha(receiptHashInput(entry)) !== entry.hash) {
          refuse("receipt hash does not match its entry");
        }
        if (
          entry.kind === "receipt" &&
          s.receipts.some((e) => e.intentId === entry.intentId && e.kind === "receipt")
        ) {
          refuse("receipts_one_per_intent_idx");
        }
        if (
          entry.kind === "addendum" &&
          !s.receipts.some(
            (e) =>
              e.workspaceId === ws &&
              e.seq === entry.receiptSeq &&
              e.kind === "receipt" &&
              e.intentId === entry.intentId,
          )
        ) {
          refuse("an addendum must name its intent's receipt");
        }
        s.receipts.push({ ...entry });
      },
    };
  }

  const receipts: ReceiptStore = {
    inWorkspace<T>(workspaceId: WorkspaceId, fn: (tx: ReceiptTransaction) => Promise<T>) {
      return lock.run(async () => {
        const draft = clone(state);
        const result = await fn(receiptTx(draft, workspaceId));
        state = draft;
        options.afterCommit?.();
        return result;
      });
    },
    snapshot(workspaceId) {
      return lock.run(async (): Promise<ChainSnapshot> => {
        const entries = chainOf(state, workspaceId).map((e) => ({ ...e }));
        const waiting = new Set(
          state.jobs
            .filter(
              (j) =>
                j.workspaceId === workspaceId &&
                j.kind === "seal_receipt" &&
                j.status === "pending",
            )
            .map((j) => j.payload["intent_id"]),
        );
        const current = new Map<string, ReceiptFacts>();
        for (const i of state.intents) {
          if (i.workspaceId !== workspaceId || waiting.has(i.id)) continue;
          const relevant =
            isReceiptStatus(i.status) ||
            i.status === "needs_attention" ||
            entries.some((e) => e.intentId === i.id);
          const f = relevant ? factsIn(state, workspaceId, i.id) : null;
          if (f !== null) current.set(i.id, f);
        }
        return { entries, current };
      });
    },
    workspaces() {
      return lock.run(async () => [
        ...new Set(state.intents.map((i) => i.workspaceId as WorkspaceId)),
      ]);
    },
    receiptOf(workspaceId, intentId) {
      return lock.run(async () => {
        const i = state.intents.find((x) => x.id === intentId && x.workspaceId === workspaceId);
        if (i === undefined) return null;
        return {
          agentId: MEMORY_AGENT,
          entries: chainOf(state, workspaceId).filter((e) => e.intentId === intentId),
        };
      });
    },
  };

  /** app.rail_workspace: the one workspace an event's reference leads to. */
  function workspaceOf(
    s: ExecState,
    providerId: string,
    rail: Rail,
    event: RailEvent,
  ): string | null {
    if (rail === "card") {
      return (
        s.cards.find((c) => c.issuerId === providerId && c.cardRef === event.cardRef)
          ?.workspaceId ?? null
      );
    }
    const found = new Set(
      s.attempts
        .filter((a) => a.providerId === providerId && a.rail === rail && a.key === event.reference)
        .map((a) => a.workspaceId),
    );
    return found.size === 1 ? ([...found][0] ?? null) : null;
  }

  const health: RailHealthStore = {
    async stats(providerIds, window): Promise<readonly ProviderCounts[]> {
      return providerIds.map((id) => {
        const latest = state.attempts
          .filter((a) => a.providerId === id)
          .sort((a, b) => b.seq - a.seq)
          .slice(0, window);
        return {
          providerId: id,
          succeeded: latest.filter((a) => a.status === "succeeded").length,
          failed: latest.filter((a) => a.status === "failed").length,
          unknown: latest.filter((a) => a.status === "unknown").length,
          p95LatencyMs: p95(latest.flatMap((a) => (a.latencyMs === null ? [] : [a.latencyMs]))),
        };
      });
    },
    async breakers(providerIds) {
      const out = new Map<ProviderId, BreakerState>();
      for (const id of providerIds) {
        const b = breakers[id];
        if (b !== undefined) out.set(id, b);
      }
      return out;
    },
    updateBreaker(providerId, fn) {
      return breakerLock.run(async () => {
        const { next, result } = fn(breakers[providerId] ?? CLOSED);
        breakers[providerId] = next;
        return result;
      });
    },
  };

  return {
    get state() {
      return holder.state;
    },
    store,
    health,
    receipts,
    approve(intent, now) {
      state.intents.push({ ...intent, status: "approved" });
      enqueueIn(state, intent.workspaceId, "execute_intent", { intent_id: intent.id }, now);
    },
    topUp(workspaceId, naira) {
      const txn = ++state.seq;
      state.entries.push(
        { workspaceId, txn, kind: "external", currency: "NGN", minor: -naira },
        { workspaceId, txn, kind: "wallet", currency: "NGN", minor: naira },
      );
    },
    balance(workspaceId, kind, currency) {
      return state.entries
        .filter((e) => e.workspaceId === workspaceId && e.kind === kind && e.currency === currency)
        .reduce((sum, e) => sum + e.minor, 0n);
    },
  };
}
