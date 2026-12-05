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
  type WorkspaceId,
} from "@ase/domain";
import type { IntentStore, IntentTransaction, StoredIntent } from "../ports";

export interface MemoryWorld {
  agents: Map<AgentId, AgentState & { workspaceId: WorkspaceId }>;
  mandates: Mandate[];
  payees: Payee[];
  intents: (StoredIntent & { workspaceId: WorkspaceId })[];
}

export function memoryWorld(): MemoryWorld {
  return { agents: new Map(), mandates: [], payees: [], intents: [] };
}

export function memoryStore(world: MemoryWorld, clockNow: () => number): IntentStore {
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
        countRequestsSince: (agentId, since) =>
          Promise.resolve(
            world.intents.filter((i) => i.agentId === agentId && i.createdAt >= since).length,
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
            createdAt: clockNow() as StoredIntent["createdAt"],
          };
          world.intents.push(stored);
          return Promise.resolve(stored);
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
