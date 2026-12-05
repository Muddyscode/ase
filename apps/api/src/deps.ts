/** Wiring: adapters into use cases. Only apps/* do this (ADR 0001). */
import {
  claudeIntentChecker,
  nodeKeyHasher,
  postgresAgentDirectory,
  postgresIntentStore,
  systemTimer,
  type Database,
} from "@ase/adapters";
import {
  authenticateAgent,
  getSpendIntent,
  submitSpendIntent,
  type Clock,
  type IntentChecker,
} from "@ase/application";
import { instant } from "@ase/domain";

export interface ApiDeps {
  readonly authenticate: ReturnType<typeof authenticateAgent>;
  readonly submit: ReturnType<typeof submitSpendIntent>;
  readonly getIntent: ReturnType<typeof getSpendIntent>;
}

export const systemClock: Clock = { now: () => instant(Date.now()) };

export interface BuildOptions {
  readonly clock?: Clock;
  /** Defaults to Claude with no key, which fails closed: every check is review. */
  readonly checker?: IntentChecker;
}

export function buildDeps(db: Database, options: BuildOptions = {}): ApiDeps {
  const clock = options.clock ?? systemClock;
  const checker = options.checker ?? claudeIntentChecker({ apiKey: null });
  const store = postgresIntentStore(db);
  return {
    authenticate: authenticateAgent(postgresAgentDirectory(db), nodeKeyHasher),
    submit: submitSpendIntent({ store, clock, checker, hasher: nodeKeyHasher, timer: systemTimer }),
    getIntent: getSpendIntent(store, clock),
  };
}
