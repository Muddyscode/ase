/**
 * Wires the worker: the Postgres stores, the clock and timer, and the rails.
 * Cards and bills run on mocks. Bank transfers use the Monnify sandbox when
 * its keys are in the environment, and mocks otherwise (ADR 0009, Q1).
 * Never both: a mock beside a real provider could "pay" by failover.
 */
import {
  mockBiller,
  mockIssuer,
  mockTransfers,
  ed25519Keys,
  ed25519Signer,
  monnifyTransfers,
  newReceiptSeed,
  noFaults,
  postgresExecutionStore,
  postgresExpiryStore,
  postgresRailHealth,
  postgresReceiptStore,
  type Database,
  type AuthoriseCallback,
  type Ed25519Signer,
  type FaultPlan,
  type MockBiller,
  type MockIssuer,
  type MockTransfers,
  type MonnifyConfig,
} from "@ase/adapters";
import {
  expireHeldIntents,
  type ExpiryReport,
  authoriseCardCharge,
  type Clock,
  type ExecutionDeps,
  type ExecutionStore,
  type Rails,
  type ReceiptKeys,
  type SealDeps,
  type Timer,
  type VerifyDeps,
} from "@ase/application";
import { createHash, randomBytes } from "node:crypto";
import { instant, type ProviderId } from "@ase/domain";

export const systemClock: Clock = { now: () => instant(Date.now()) };

export interface MockRails extends Rails {
  readonly issuers: readonly MockIssuer[];
  readonly transfers: readonly MockTransfers[];
  readonly billers: readonly MockBiller[];
}

export interface MockRailOptions {
  readonly timer: Timer;
  readonly clock: Clock;
  /** Where the issuer asks before approving a charge. */
  readonly store: ExecutionStore;
  readonly faults?: FaultPlan;
  /** The issuer's own wait for Àṣẹ's answer; defaults to `timer`. */
  readonly authoriseTimer?: Timer;
  /** Keeps card references unique when several mock instances share a database. */
  readonly refPrefix?: string;
  /** Signs and checks the mocks' webhooks; the known test secret if not given. */
  readonly webhookSecret?: string;
  /**
   * How the mock issuers ask Àṣẹ about a charge. Defaults to the use case in
   * this process; the demo sends a signed request to the real route.
   */
  readonly authorise?: AuthoriseCallback;
}

/** Three issuers, two transfer providers and one biller, all mocks. */
export function mockRails(options: MockRailOptions): MockRails {
  const faults = options.faults ?? noFaults;
  const authorise =
    options.authorise ?? authoriseCardCharge({ store: options.store, clock: options.clock });
  const prefix = {
    ...(options.refPrefix === undefined ? {} : { refPrefix: options.refPrefix }),
    ...(options.webhookSecret === undefined ? {} : { webhookSecret: options.webhookSecret }),
  };
  const issuer = (id: string) =>
    mockIssuer({
      id,
      timer: options.timer,
      faults,
      authorise,
      now: () => options.clock.now(),
      ...prefix,
      ...(options.authoriseTimer === undefined ? {} : { authoriseTimer: options.authoriseTimer }),
    });
  return {
    issuers: [issuer("mock-issuer-a"), issuer("mock-issuer-b"), issuer("mock-issuer-c")],
    transfers: [
      mockTransfers({ id: "mock-transfer-a", timer: options.timer, faults, ...prefix }),
      mockTransfers({ id: "mock-transfer-b", timer: options.timer, faults, ...prefix }),
    ],
    billers: [mockBiller({ id: "mock-biller-a", timer: options.timer, faults, ...prefix })],
  };
}

/**
 * The Monnify sandbox settings, if all of them are set; null otherwise.
 * Only a sandbox base URL is accepted (CLAUDE.md: sandbox money only).
 */
export function monnifyFromEnv(
  env: Readonly<Record<string, string | undefined>>,
): MonnifyConfig | null {
  const baseUrl = env["MONNIFY_BASE_URL"] ?? "";
  const apiKey = env["MONNIFY_API_KEY"] ?? "";
  const secretKey = env["MONNIFY_SECRET_KEY"] ?? "";
  const walletAccountNumber = env["MONNIFY_WALLET_ACCOUNT_NUMBER"] ?? "";
  if ([baseUrl, apiKey, secretKey, walletAccountNumber].some((v) => v === "")) return null;
  if (new URL(baseUrl).hostname !== "sandbox.monnify.com") {
    throw new Error("MONNIFY_BASE_URL must be the Monnify sandbox (sandbox money only).");
  }
  return {
    id: "monnify" as ProviderId,
    baseUrl,
    apiKey,
    secretKey,
    walletAccountNumber,
    // Header names and size only: enough to check our reading of Monnify's
    // signature against the first real delivery, without logging a secret.
    onUnverifiedWebhook: (info) => {
      console.warn(JSON.stringify({ event: "webhook_unverified", provider: "monnify", ...info }));
    },
  };
}

export const sha256Hex = (text: string): string =>
  createHash("sha256").update(text, "utf8").digest("hex");

/**
 * The receipt key (ADR 0011, 2.2 and A6). RECEIPT_SIGNING_KEY is a 32-byte
 * seed in base64; RECEIPT_PUBLIC_KEYS lists older public keys, comma
 * separated, so receipts sealed before a rotation still verify. Hosted, a
 * missing key stops the process: a random one would seal receipts nobody
 * could verify after a restart. Locally and in tests, a key per process.
 */
export interface ReceiptKeyring {
  readonly signer: Ed25519Signer;
  readonly keys: ReceiptKeys;
  /** True when the key was made up for this process. */
  readonly ephemeral: boolean;
}

export function receiptKeyring(env: Readonly<Record<string, string | undefined>>): ReceiptKeyring {
  const seed = env["RECEIPT_SIGNING_KEY"] ?? "";
  const hosted = env["NODE_ENV"] === "production" || env["VERCEL"] === "1";
  if (seed === "" && hosted) {
    throw new Error(
      "Set RECEIPT_SIGNING_KEY (pnpm --filter @ase/worker receipt-key makes one): " +
        "receipts sealed with a throwaway key could never be verified.",
    );
  }
  const signer = ed25519Signer(seed === "" ? newReceiptSeed() : seed);
  const older = (env["RECEIPT_PUBLIC_KEYS"] ?? "")
    .split(",")
    .map((k) => k.trim())
    .filter((k) => k !== "");
  return {
    signer,
    keys: ed25519Keys([signer.publicKey.publicKey, ...older]),
    ephemeral: seed === "",
  };
}

export interface WorkerHooks {
  /** Given the mocks' webhook secret, how a mock issuer asks Àṣẹ about a charge. */
  readonly authorise?: (webhookSecret: string) => AuthoriseCallback;
}

export function workerDeps(
  db: Database,
  timer: Timer,
  clock: Clock = systemClock,
  env: Readonly<Record<string, string | undefined>> = {},
  hooks: WorkerHooks = {},
): ExecutionDeps & {
  readonly rails: Rails;
  /** The mock card issuers, which the demo's mock merchant charges. */
  readonly mockIssuers: readonly MockIssuer[];
  readonly transfersVia: string;
  readonly seal: SealDeps;
  readonly verify: VerifyDeps;
  readonly receiptKeyEphemeral: boolean;
  /** Held intents older than 24 hours expire (ADR 0013, 2.6). */
  readonly expireHeld: () => Promise<ExpiryReport>;
} {
  const store = postgresExecutionStore(db);
  const receipts = postgresReceiptStore(db);
  const keyring = receiptKeyring(env);
  // The mocks' test secret is in the repo, so a hosted API must not accept
  // it: without MOCK_WEBHOOK_SECRET, a random one per process shuts the
  // mock webhook routes to everyone outside.
  const given = env["MOCK_WEBHOOK_SECRET"] ?? "";
  const secret = given.length >= 32 ? given : randomBytes(32).toString("hex");
  const mocks = mockRails({
    timer,
    clock,
    store,
    webhookSecret: secret,
    ...(hooks.authorise === undefined ? {} : { authorise: hooks.authorise(secret) }),
  });
  const monnify = monnifyFromEnv(env);
  return {
    store,
    health: postgresRailHealth(db),
    rails: monnify === null ? mocks : { ...mocks, transfers: [monnifyTransfers(monnify)] },
    mockIssuers: mocks.issuers,
    transfersVia: monnify === null ? "mock transfers" : "the Monnify sandbox",
    clock,
    timer,
    seal: { receipts, signer: keyring.signer, clock, sha256Hex },
    verify: { receipts, keys: keyring.keys, sha256Hex },
    receiptKeyEphemeral: keyring.ephemeral,
    expireHeld: () => expireHeldIntents({ store: postgresExpiryStore(db), clock })(),
  };
}
