/** GetSpendIntent: an agent reads one of its own intents, and nothing else. */
import { IntentId } from "@ase/domain";
import type { IntentStore, StoredIntent } from "../ports";
import type { AuthenticatedAgent } from "./authenticate-agent";

export function getSpendIntent(store: IntentStore) {
  return (agent: AuthenticatedAgent, id: string): Promise<StoredIntent | null> =>
    store.inWorkspace(agent.workspaceId, (tx) => tx.findIntent(agent.agentId, IntentId(id)));
}
