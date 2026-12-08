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
  p95,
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
  type WorkspaceId,
} from "@ase/domain";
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
  StoredAttempt,
  StoredCard,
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
  quote: { sellMinor: bigint; buyMinor: bigint } | null;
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

export interface ExecState {
  intents: MemIntent[];
  attempts: MemAttempt[];
  cards: MemCard[];
  failures: { workspaceId: string; intentId: string; code: string; message: string }[];
  entries: MemEntry[];
  jobs: MemJob[];
  authorisations: { cardId: string; amountMinor: bigint; outcome: string; at: number }[];
  payees: { id: string; workspaceId: string; target: PayoutTarget }[];
  revokedMandates: string[];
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
    payees: [],
    revokedMandates: [],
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

export interface MemoryExecutionOptions {
  /** Called after each committed transaction; throw from it to simulate a crash. */
  readonly afterCommit?: () => void;
}

export interface MemoryExecution {
  readonly state: ExecState;
  readonly store: ExecutionStore;
  readonly health: RailHealthStore;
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
        : { sell: Money.of(i.quote.sellMinor, "NGN"), buy: Money.of(i.quote.buyMinor, "USD") },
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
  const lock = new Mutex();
  const breakerLock = new Mutex();
  // Outside the transactional state: breakers change in their own short transactions.
  const breakers: Record<string, BreakerState> = {};
  let jobSeq = 0;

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
    return {
      async lockIntent(id) {
        const i = intent(id);
        return i === undefined ? null : exec(i);
      },
      async lockWallet() {},
      async balance(kind, currency) {
        return s.entries
          .filter((e) => e.workspaceId === ws && e.kind === kind && e.currency === currency)
          .reduce((sum, e) => sum + e.minor, 0n);
      },
      async post(posting: Posting) {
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
      },
      async setStatus(id, from, to) {
        const i = intent(id);
        if (i === undefined || i.status !== from) return false;
        if (!canTransition(from, to)) refuse(`spend intent cannot go from ${from} to ${to}`);
        i.status = to;
        if (to === "approved") enqueueIn(s, ws, "execute_intent", { intent_id: id }, 0);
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
        return true;
      },
      async setCardStatus(cardId, status: CardStatus) {
        const c = s.cards.find((x) => x.id === cardId && x.workspaceId === ws);
        if (c === undefined) return;
        if (c.status === "closed" && status !== "closed") refuse("a closed card stays closed");
        c.status = status;
      },
      async recordFailure(id, code, message) {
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
      ) {
        s.authorisations.push({
          cardId: card.id,
          amountMinor: charge.amountMinor,
          outcome: answer.outcome,
          at,
        });
      },
    };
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
  };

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
