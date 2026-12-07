/**
 * GetSpendIntent: an agent reads one of its own intents, and nothing else.
 * An intent stuck in `evaluating` (its request died between the two
 * transactions) is finished here as a timeout, which means review (ADR 0007, A7).
 */
import { IntentId, failedIntentCheck } from "@ase/domain";
import type { Clock, IntentStore, StoredIntent } from "../ports";
import type { AuthenticatedAgent } from "./authenticate-agent";
import { NOT_QUOTED, finishEvaluation, isStuck } from "./decide";

export function getSpendIntent(store: IntentStore, clock: Clock) {
  return (agent: AuthenticatedAgent, id: string): Promise<StoredIntent | null> =>
    store.inWorkspace(agent.workspaceId, async (tx) => {
      const intentId = IntentId(id);
      const found = await tx.findIntent(agent.agentId, intentId);
      if (found === null || !isStuck(found, clock.now())) return found;
      // Lock, then read again: another request may be finishing it.
      const state = await tx.lockAgent(agent.agentId);
      if (state === null) return found;
      const current = await tx.findIntent(agent.agentId, intentId);
      const now = clock.now();
      if (current === null || !isStuck(current, now)) return current;
      return finishEvaluation(
        tx,
        state,
        current,
        failedIntentCheck("timeout", null),
        NOT_QUOTED,
        now,
      );
    });
}
