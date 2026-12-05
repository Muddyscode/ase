/** Wiring: adapters into use cases. Only apps/* do this (ADR 0001). */
import {
  nodeKeyHasher,
  postgresAgentDirectory,
  postgresIntentStore,
  type Database,
} from "@ase/adapters";
import { authenticateAgent, getSpendIntent, submitSpendIntent, type Clock } from "@ase/application";
import { instant } from "@ase/domain";

export interface ApiDeps {
  readonly authenticate: ReturnType<typeof authenticateAgent>;
  readonly submit: ReturnType<typeof submitSpendIntent>;
  readonly getIntent: ReturnType<typeof getSpendIntent>;
}

export const systemClock: Clock = { now: () => instant(Date.now()) };

export function buildDeps(db: Database, clock: Clock = systemClock): ApiDeps {
  const store = postgresIntentStore(db);
  return {
    authenticate: authenticateAgent(postgresAgentDirectory(db), nodeKeyHasher),
    submit: submitSpendIntent(store, clock),
    getIntent: getSpendIntent(store),
  };
}
