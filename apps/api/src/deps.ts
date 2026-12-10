/** Wiring: adapters into use cases. Only apps/* do this (ADR 0001). */
import {
  claudeIntentChecker,
  mockFxProvider,
  nodeKeyHasher,
  postgresAgentDirectory,
  postgresIntentStore,
  postgresReceiptStore,
  systemTimer,
  type Database,
} from "@ase/adapters";
import {
  authenticateAgent,
  getBudget,
  getIntentCard,
  getSpendIntent,
  listAgentPayees,
  noMerchantCheckouts,
  payCheckout,
  submitSpendIntent,
  type MerchantCheckout,
  type Clock,
  type ExecutionDeps,
  type FxProvider,
  type IntentChecker,
  type VerifyDeps,
} from "@ase/application";
import { instant, type FxUnavailableReason } from "@ase/domain";
import { receiptKeyring, sha256Hex, workerDeps } from "@ase/worker/wiring";

export interface ApiDeps {
  readonly authenticate: ReturnType<typeof authenticateAgent>;
  readonly submit: ReturnType<typeof submitSpendIntent>;
  readonly getIntent: ReturnType<typeof getSpendIntent>;
  /** Webhooks, card authorisation and the worker tick run on these. */
  readonly execution: ExecutionDeps;
  readonly sha256Hex: (text: string) => string;
  /** Receipts and the public keys that verify them (ADR 0011). */
  readonly receipts: VerifyDeps;
  /** ADR 0012: what an agent can see and do beyond asking. */
  readonly getBudget: ReturnType<typeof getBudget>;
  readonly listPayees: ReturnType<typeof listAgentPayees>;
  readonly getCard: ReturnType<typeof getIntentCard>;
  readonly payCheckout: ReturnType<typeof payCheckout>;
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
  /** With a custom execution, the receipts to serve; defaults to Postgres and the env keys. */
  readonly receipts?: VerifyDeps;
  /** Merchants with a registered agent checkout; none unless the demo wires mock Vercel. */
  readonly merchants?: MerchantCheckout;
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
  const env = options.env ?? {};
  // One keyring for sealing and serving: the worker wiring holds both.
  const wired = options.execution === undefined ? workerDeps(db, systemTimer, clock, env) : null;
  const execution: ExecutionDeps = options.execution ?? (wired as ExecutionDeps);
  const receipts: VerifyDeps = options.receipts ??
    wired?.verify ?? {
      receipts: postgresReceiptStore(db),
      keys: receiptKeyring(env).keys,
      sha256Hex,
    };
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
    execution,
    sha256Hex,
    receipts,
    getBudget: getBudget(store, clock),
    listPayees: listAgentPayees(store, clock),
    getCard: getIntentCard(execution.store),
    payCheckout: payCheckout({
      intents: store,
      execution: execution.store,
      rails: execution.rails,
      merchants: options.merchants ?? noMerchantCheckouts,
    }),
  };
}
