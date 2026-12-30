/**
 * An in-memory IntentStore for use-case tests. One workspace at a time is
 * visible, like RLS, and transactions run one after another, like the
 * agent-row lock.
 */
import {
  COMMITTED_STATUSES,
  IntentId,
  KEY_DAY_STATUSES,
  Money,
  type AgentId,
  type AgentState,
  type FxQuote,
  type FxRate,
  type Instant,
  type Mandate,
  type Payee,
  type PauseState,
  type PersonRuleFacts,
  type IntentCheck,
  type IntentStatus,
  type WorkspaceId,
} from "@ase/domain";
import type {
  CachedIntentCheck,
  FxProvider,
  FxStore,
  FxTransaction,
  StoredQuote,
  IntentChecker,
  IntentQuestion,
  IntentStore,
  IntentTransaction,
  StoredDecision,
  StoredIntent,
  KeyHasher,
  Timer,
} from "../ports";

export interface MemoryWorld {
  /** `desk` marks the payments desk (migration 0028); absent means an agent. */
  agents: Map<AgentId, AgentState & { workspaceId: WorkspaceId; desk?: boolean }>;
  mandates: Mandate[];
  payees: Payee[];
  intents: (StoredIntent & {
    workspaceId: WorkspaceId;
    apiKeyId?: string | null;
    preparedBy?: string | null;
  })[];
  intentChecks: (CachedIntentCheck & {
    workspaceId: WorkspaceId;
    questionHash: string;
    createdAt: number;
  })[];
  /** Every engine decision written, in order (decisions are append-only). */
  decisions: { intentId: string; decision: StoredDecision }[];
  /** Every FX quote written, in order. */
  quotes: (StoredQuote & { workspaceId: WorkspaceId; intentId: string })[];
  /** fx_tolerance_bps per workspace; 200 when not set (the column default). */
  toleranceBps: Map<WorkspaceId, number>;
  /** Workspaces paused now, and until when (app.pause_state). Absent: running. */
  pauses: Map<WorkspaceId, PauseState>;
  /**
   * Rule 13's facts per workspace. Absent: a known payee, no bank change and
   * night payments allowed, so a test meets rule 13 only when it asks to.
   */
  personFacts: Map<WorkspaceId, Partial<PersonRuleFacts>>;
}

export function memoryWorld(): MemoryWorld {
  return {
    agents: new Map(),
    mandates: [],
    payees: [],
    intents: [],
    intentChecks: [],
    decisions: [],
    quotes: [],
    toleranceBps: new Map(),
    pauses: new Map(),
    personFacts: new Map(),
  };
}

/** The quote an intent shows: the locked one, else the newest (ADR 0008, 2.9). */
function quoteOf(world: MemoryWorld, intentId: string): StoredQuote | null {
  const mine = world.quotes.filter((q) => q.intentId === intentId);
  const pick = mine.find((q) => q.lockedAt !== null) ?? mine.at(-1);
  return pick === undefined ? null : bare(pick);
}

/** A stored quote without the store's own bookkeeping fields. */
function bare(q: StoredQuote & { workspaceId: WorkspaceId; intentId: string }): StoredQuote {
  return {
    id: q.id,
    rateMicro: q.rateMicro,
    sell: q.sell,
    buy: q.buy,
    source: q.source,
    rateAsOf: q.rateAsOf,
    quotedAt: q.quotedAt,
    expiresAt: q.expiresAt,
    lockedAt: q.lockedAt,
  };
}

let nextQuoteId = 1;

function insertQuote(
  world: MemoryWorld,
  workspaceId: WorkspaceId,
  intentId: string,
  quote: FxQuote,
): StoredQuote {
  // The database's rules (migrations 0005 and 0012), so tests catch what it would refuse.
  const intent = world.intents.find((i) => i.id === intentId && i.workspaceId === workspaceId);
  if (intent === undefined || intent.rail !== "card" || !intent.amount.equals(quote.buy)) {
    throw new Error("an FX quote buys exactly a card intent's amount");
  }
  if (quote.lockedAt !== null) {
    if (quote.lockedAt > quote.expiresAt) throw new Error("violates locked_at <= expires_at");
    if (world.quotes.some((q) => q.intentId === intentId && q.lockedAt !== null)) {
      throw new Error("duplicate key value violates unique constraint fx_quotes_one_locked_idx");
    }
  }
  const stored = { ...quote, id: `quote_${nextQuoteId++}` };
  world.quotes.push({ ...stored, workspaceId, intentId });
  return stored;
}

const DUPLICATE_STATUSES: readonly IntentStatus[] = [...COMMITTED_STATUSES, "awaiting_approval"];

export function memoryStore(world: MemoryWorld): IntentStore & FxStore {
  let queue: Promise<unknown> = Promise.resolve();
  let nextId = 1;
  const view = (i: StoredIntent | undefined): StoredIntent | null =>
    i === undefined ? null : { ...i, fx: quoteOf(world, i.id) };
  return {
    inWorkspace<T>(
      workspaceId: WorkspaceId,
      fn: (tx: IntentTransaction & FxTransaction) => Promise<T>,
    ): Promise<T> {
      const tx: IntentTransaction & FxTransaction = {
        lockAgent: (agentId) => {
          const a = world.agents.get(agentId);
          return Promise.resolve(
            a !== undefined && a.workspaceId === workspaceId
              ? { id: a.id, status: a.status, desk: a.desk ?? false }
              : null,
          );
        },
        pauseState: (now) => {
          const p = world.pauses.get(workspaceId);
          return Promise.resolve(
            p === undefined || (p.pausedUntil !== null && p.pausedUntil <= now) ? null : p,
          );
        },
        personRuleFacts: (_mandateId, payeeId) =>
          Promise.resolve({
            payeeHasSettled: payeeId === null ? null : true,
            bankChangedAt: null,
            bankChangeHoldHours: 24,
            nightStarts: "22:00",
            nightEnds: "06:00",
            timezone: "Africa/Lagos",
            allowNight: true,
            ...world.personFacts.get(workspaceId),
          }),
        findByIdempotencyKey: (agentId, key) =>
          Promise.resolve(
            view(world.intents.find((i) => i.agentId === agentId && i.idempotencyKey === key)),
          ),
        mandateInForce: (agentId, now, currency) => {
          const mine = world.mandates
            .filter(
              (m) =>
                m.agentId === agentId &&
                m.workspaceId === workspaceId &&
                (currency === undefined || m.currency === currency),
            )
            .sort((x, y) => y.version - x.version);
          return Promise.resolve(mine.find((m) => m.activeFrom <= now) ?? mine[0] ?? null);
        },
        findPayee: (payeeId) =>
          Promise.resolve(
            world.payees.find((p) => p.id === payeeId && p.workspaceId === workspaceId) ?? null,
          ),
        countRequestsSince: (agentId, since, excluding) =>
          Promise.resolve(
            world.intents.filter(
              (i) => i.agentId === agentId && i.createdAt >= since && i.id !== excluding,
            ).length,
          ),
        keySpendSince: (keyId, since) => {
          let nairaMinor = 0n;
          let unquotedUsdMinor = 0n;
          for (const i of world.intents) {
            if (i.workspaceId !== workspaceId || i.apiKeyId !== keyId) continue;
            if (i.createdAt < since || !KEY_DAY_STATUSES.includes(i.status)) continue;
            if (i.amount.currency === "NGN") nairaMinor += i.amount.minor;
            else {
              const q = quoteOf(world, i.id);
              if (q === null) unquotedUsdMinor += i.amount.minor;
              else nairaMinor += q.sell.minor;
            }
          }
          return Promise.resolve({ nairaMinor, unquotedUsdMinor });
        },
        committedSpend: (agentId, currency, window) =>
          Promise.resolve(
            world.intents
              .filter(
                (i) =>
                  i.agentId === agentId &&
                  i.amount.currency === currency &&
                  i.createdAt >= window.start &&
                  i.createdAt < window.end &&
                  COMMITTED_STATUSES.includes(i.status),
              )
              .reduce((sum, i) => sum.plus(i.amount), Money.zero(currency)),
          ),
        record: (n) => {
          const stored = {
            id: IntentId(`intent_${nextId++}`),
            workspaceId,
            agentId: n.agentId,
            mandateId: n.mandateId,
            idempotencyKey: n.idempotencyKey,
            requestHash: n.requestHash,
            rail: n.rail,
            amount: n.amount,
            merchant: n.merchant,
            payeeId: n.payeeId,
            task: n.task,
            reason: n.reason,
            status: n.path[n.path.length - 1] ?? "submitted",
            decision: n.decision,
            fx: null,
            createdAt: n.createdAt,
            apiKeyId: n.apiKeyId ?? null,
            preparedBy: n.preparedBy ?? null,
            standingApproval: n.standingApproval ?? null,
            ownerPass: n.ownerPass ?? null,
            payeeConfirmedBy: n.payeeConfirmedBy ?? null,
          };
          world.intents.push(stored);
          if (n.decision !== null)
            world.decisions.push({ intentId: stored.id, decision: n.decision });
          if (n.quote !== null) insertQuote(world, workspaceId, stored.id, n.quote);
          return Promise.resolve(view(stored) as StoredIntent);
        },
        paymentHistory: (agentId, target, amount, duplicatesSince, limit, excluding) => {
          const same = world.intents.filter(
            (i) =>
              i.workspaceId === workspaceId &&
              i.agentId === agentId &&
              i.id !== excluding &&
              i.amount.currency === amount.currency &&
              (target.merchant !== undefined
                ? i.merchant === target.merchant
                : i.payeeId === target.payeeId),
          );
          const prior = same
            .filter((i) => COMMITTED_STATUSES.includes(i.status))
            .sort((x, y) => y.createdAt - x.createdAt)
            .slice(0, limit)
            .map((i) => i.amount);
          const duplicates = same.filter(
            (i) =>
              DUPLICATE_STATUSES.includes(i.status) &&
              i.createdAt >= duplicatesSince &&
              i.amount.equals(amount),
          ).length;
          return Promise.resolve({ priorAmounts: prior, duplicatesInWindow: duplicates });
        },
        findCachedIntentCheck: (questionHash, since) => {
          const hit = world.intentChecks
            .filter(
              (c) =>
                c.workspaceId === workspaceId &&
                c.questionHash === questionHash &&
                c.createdAt >= since,
            )
            .sort((x, y) => y.createdAt - x.createdAt)[0];
          return Promise.resolve(
            hit === undefined
              ? null
              : { verdict: hit.verdict, reason: hit.reason, model: hit.model },
          );
        },
        saveIntentCheck: (questionHash, check, createdAt) => {
          world.intentChecks.push({ ...check, workspaceId, questionHash, createdAt });
          return Promise.resolve();
        },
        finishEvaluation: (intent, status, decision, quote) => {
          const index = world.intents.findIndex(
            (i) => i.id === intent.id && i.workspaceId === workspaceId,
          );
          const current = world.intents[index];
          if (current === undefined || current.status !== "evaluating") {
            return Promise.reject(new Error("spend intent cannot leave a non-evaluating status"));
          }
          const next = { ...current, status, decision };
          world.intents[index] = next;
          world.decisions.push({ intentId: intent.id, decision });
          if (quote !== null) insertQuote(world, workspaceId, intent.id, quote);
          return Promise.resolve(view(next) as StoredIntent);
        },
        findIntent: (agentId, id) =>
          Promise.resolve(
            view(
              world.intents.find(
                (i) => i.id === id && i.agentId === agentId && i.workspaceId === workspaceId,
              ),
            ),
          ),
        findIntentById: (id) =>
          Promise.resolve(
            view(world.intents.find((i) => i.id === id && i.workspaceId === workspaceId)),
          ),
        fxToleranceBps: () => Promise.resolve(world.toleranceBps.get(workspaceId) ?? 200),
        quotesFor: (intentId) =>
          Promise.resolve(
            world.quotes
              .filter((q) => q.intentId === intentId && q.workspaceId === workspaceId)
              .map(bare),
          ),
        saveQuote: (intentId, quote) =>
          Promise.resolve(insertQuote(world, workspaceId, intentId, quote)),
        lockQuote: (quoteId, at) => {
          const q = world.quotes.find((x) => x.id === quoteId && x.workspaceId === workspaceId);
          if (q === undefined || q.lockedAt !== null || at > q.expiresAt) {
            return Promise.resolve(false);
          }
          if (world.quotes.some((x) => x.intentId === q.intentId && x.lockedAt !== null)) {
            return Promise.reject(new Error("fx_quotes_one_locked_idx"));
          }
          world.quotes[world.quotes.indexOf(q)] = { ...q, lockedAt: at };
          return Promise.resolve(true);
        },
        recordDecision: (intentId, decision) => {
          const i = world.intents.findIndex(
            (x) => x.id === intentId && x.workspaceId === workspaceId,
          );
          const current = world.intents[i];
          if (current === undefined) return Promise.reject(new Error("no such intent"));
          world.intents[i] = { ...current, decision };
          world.decisions.push({ intentId, decision });
          return Promise.resolve();
        },
      };
      const run = queue.then(() => fn(tx));
      queue = run.catch(() => undefined);
      return run;
    },
  };
}

/** A checker you script: a fixed answer, a delay, a throw, or a hang. */
export interface FakeChecker {
  calls: number;
  questions: IntentQuestion[];
  answer: IntentCheck | "throw" | "hang";
  /** Called before answering; await something here to hold the check open. */
  gate: () => Promise<void>;
}

export function fakeChecker(
  answer: FakeChecker["answer"] = {
    result: "consistent",
    reason: "Fits the purpose.",
    model: "fake-model",
    cached: false,
  },
): FakeChecker & IntentChecker {
  const fake: FakeChecker & IntentChecker = {
    calls: 0,
    questions: [],
    answer,
    gate: () => Promise.resolve(),
    async check(question, _deadlineMs, onUsage) {
      fake.calls += 1;
      fake.questions.push(question);
      await fake.gate();
      if (fake.answer === "throw") throw new Error("checker exploded");
      if (fake.answer === "hang") return new Promise(() => undefined);
      onUsage?.({ model: "fake-model", inputTokens: 400, outputTokens: 60 });
      return fake.answer;
    },
  };
  return fake;
}

/** A timer the test fires by hand. */
export function manualTimer(): Timer & { fire(): void; pending: number } {
  const waiting = new Set<() => void>();
  return {
    get pending() {
      return waiting.size;
    },
    after() {
      let done: () => void = () => undefined;
      const elapsed = new Promise<void>((resolve) => (done = resolve));
      waiting.add(done);
      return { elapsed, cancel: () => waiting.delete(done) };
    },
    fire() {
      for (const done of [...waiting]) done();
      waiting.clear();
    },
  };
}

/** SHA-256 is not needed to test the use case; any stable function will do. */
export const fakeHasher: KeyHasher = {
  sha256Hex: (text) => {
    let h = 0n;
    for (const ch of text) h = (h * 131n + BigInt(ch.codePointAt(0) ?? 0)) % (1n << 252n);
    return h.toString(16).padStart(64, "0");
  },
  equal: (a, b) => a === b,
};

/** An FX provider you script: a rate, a throw, or a hang; and a gate to delay it. */
export interface FakeFx {
  calls: number;
  /** Kobo per dollar x 1,000,000; N1,600.00 by default. */
  rateMicro: bigint;
  /** When the rate was true; defaults to the clock's now at the call. */
  asOf: (() => Instant) | null;
  source: string;
  answer: "rate" | "throw" | "hang";
  gate: () => Promise<void>;
}

export function fakeFx(now: () => Instant): FakeFx & FxProvider {
  const fake: FakeFx & FxProvider = {
    calls: 0,
    rateMicro: 160_000_000_000n,
    asOf: null,
    source: "fake",
    answer: "rate",
    gate: () => Promise.resolve(),
    async rate(): Promise<FxRate> {
      fake.calls += 1;
      await fake.gate();
      if (fake.answer === "throw") throw new Error("fx feed down");
      if (fake.answer === "hang") return new Promise(() => undefined);
      return {
        rateMicro: fake.rateMicro,
        asOf: fake.asOf === null ? now() : fake.asOf(),
        source: fake.source,
      };
    },
  };
  return fake;
}
