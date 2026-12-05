/**
 * An in-memory IntentStore for use-case tests. One workspace at a time is
 * visible, like RLS, and transactions run one after another, like the
 * agent-row lock.
 */
import {
  COMMITTED_STATUSES,
  IntentId,
  Money,
  type AgentId,
  type AgentState,
  type Mandate,
  type Payee,
  type IntentCheck,
  type IntentStatus,
  type WorkspaceId,
} from "@ase/domain";
import type {
  CachedIntentCheck,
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
  agents: Map<AgentId, AgentState & { workspaceId: WorkspaceId }>;
  mandates: Mandate[];
  payees: Payee[];
  intents: (StoredIntent & { workspaceId: WorkspaceId })[];
  intentChecks: (CachedIntentCheck & {
    workspaceId: WorkspaceId;
    questionHash: string;
    createdAt: number;
  })[];
  /** Every engine decision written, in order (decisions are append-only). */
  decisions: { intentId: string; decision: StoredDecision }[];
}

export function memoryWorld(): MemoryWorld {
  return {
    agents: new Map(),
    mandates: [],
    payees: [],
    intents: [],
    intentChecks: [],
    decisions: [],
  };
}

const DUPLICATE_STATUSES: readonly IntentStatus[] = [...COMMITTED_STATUSES, "awaiting_approval"];

export function memoryStore(world: MemoryWorld): IntentStore {
  let queue: Promise<unknown> = Promise.resolve();
  let nextId = 1;
  return {
    inWorkspace(workspaceId, fn) {
      const tx: IntentTransaction = {
        lockAgent: (agentId) => {
          const a = world.agents.get(agentId);
          return Promise.resolve(
            a !== undefined && a.workspaceId === workspaceId
              ? { id: a.id, status: a.status }
              : null,
          );
        },
        findByIdempotencyKey: (agentId, key) =>
          Promise.resolve(
            world.intents.find((i) => i.agentId === agentId && i.idempotencyKey === key) ?? null,
          ),
        mandateInForce: (agentId, now) => {
          const mine = world.mandates
            .filter((m) => m.agentId === agentId && m.workspaceId === workspaceId)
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
            createdAt: n.createdAt,
          };
          world.intents.push(stored);
          if (n.decision !== null)
            world.decisions.push({ intentId: stored.id, decision: n.decision });
          return Promise.resolve(stored);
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
        finishEvaluation: (intent, status, decision) => {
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
          return Promise.resolve(next);
        },
        findIntent: (agentId, id) =>
          Promise.resolve(
            world.intents.find(
              (i) => i.id === id && i.agentId === agentId && i.workspaceId === workspaceId,
            ) ?? null,
          ),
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
    async check(question) {
      fake.calls += 1;
      fake.questions.push(question);
      await fake.gate();
      if (fake.answer === "throw") throw new Error("checker exploded");
      if (fake.answer === "hang") return new Promise(() => undefined);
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
