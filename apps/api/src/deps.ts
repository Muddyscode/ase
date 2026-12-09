/** Wiring: adapters into use cases. Only apps/* do this (ADR 0001). */
import {
  claudeIntentChecker,
  mockFxProvider,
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
  type ExecutionDeps,
  type FxProvider,
  type IntentChecker,
} from "@ase/application";
import { instant, type FxUnavailableReason } from "@ase/domain";
import { sha256Hex, workerDeps } from "@ase/worker/wiring";

export interface ApiDeps {
  readonly authenticate: ReturnType<typeof authenticateAgent>;
  readonly submit: ReturnType<typeof submitSpendIntent>;
  readonly getIntent: ReturnType<typeof getSpendIntent>;
  /** Webhooks, card authorisation and the worker tick run on these. */
  readonly execution: ExecutionDeps;
  readonly sha256Hex: (text: string) => string;
}

export const systemClock: Clock = { now: () => instant(Date.now()) };

export interface BuildOptions {
  readonly clock?: Clock;
  /** Defaults to Claude with no key, which fails closed: every check is review. */
  readonly checker?: IntentChecker;
  /** Defaults to the mock at N1,600.00 per dollar (ADR 0008, A2). */
  readonly fx?: FxProvider;
  /** Defaults to the worker's wiring: the same rails, so a webhook finds its provider. */
  readonly execution?: ExecutionDeps;
  /** For the worker wiring: the Monnify sandbox keys, if any. */
  readonly env?: Readonly<Record<string, string | undefined>>;
}

/** One JSON line per card with no usable rate; no request content (ADR 0008, 2.4). */
export const logFxUnavailable = (reason: FxUnavailableReason): void => {
  console.error(JSON.stringify({ event: "fx_rate_failed", reason }));
};

export function buildDeps(db: Database, options: BuildOptions = {}): ApiDeps {
  const clock = options.clock ?? systemClock;
  const checker = options.checker ?? claudeIntentChecker({ apiKey: null });
  const fx = options.fx ?? mockFxProvider({ now: () => clock.now() });
  const store = postgresIntentStore(db);
  return {
    authenticate: authenticateAgent(postgresAgentDirectory(db), nodeKeyHasher),
    submit: submitSpendIntent({
      store,
      clock,
      checker,
      hasher: nodeKeyHasher,
      timer: systemTimer,
      fx,
      onFxUnavailable: logFxUnavailable,
    }),
    getIntent: getSpendIntent(store, clock),
    execution: options.execution ?? workerDeps(db, systemTimer, clock, options.env ?? {}),
    sha256Hex,
  };
}
