/**
 * Ports: what the use cases need from the outside world (ADR 0006, 2.1).
 * Adapters implement them; apps wire them in. Nothing here does I/O.
 */
import type {
  AgentId,
  AgentState,
  Currency,
  DecisionCheck,
  FxQuote,
  FxRate,
  Instant,
  IntentCheck,
  IntentId,
  IntentStatus,
  Mandate,
  MandateId,
  Money,
  Outcome,
  Payee,
  PayeeId,
  PayeeKind,
  PauseState,
  PeriodWindow,
  PersonRuleFacts,
  Rail,
  WorkspaceId,
  OwnerPass,
} from "@ase/domain";

export interface Clock {
  now(): Instant;
}

/** A cancellable wait, so the use case can cut off a slow checker without Node types. */
export interface Timer {
  after(ms: number): { readonly elapsed: Promise<void>; cancel(): void };
}

/** SHA-256 and a constant-time comparison, for agent keys. */
export interface KeyHasher {
  sha256Hex(text: string): string;
  /** Constant time for equal-length inputs. */
  equal(a: string, b: string): boolean;
}

/** What a key may do (ADR 0016 rule 41). Adding payees is never one. */
export const KEY_SCOPES = ["payments:create", "receipts:read", "webhooks:manage"] as const;
export type KeyScope = (typeof KEY_SCOPES)[number];

/** One key's own grant (migration 0027). Its limits only make things stricter. */
export interface KeyGrant {
  readonly keyId: string;
  readonly environment: "sandbox" | "live";
  readonly scopes: readonly KeyScope[];
  /** Null means no limit beyond the agent's mandates. */
  readonly limitPerPaymentMinor: bigint | null;
  readonly limitPerDayMinor: bigint | null;
  readonly limitRequestsPerMinute: number | null;
}

/** What the database knows about a key prefix (migrations 0009 and 0027). */
export interface AgentCredentials {
  readonly agentId: AgentId;
  readonly workspaceId: WorkspaceId;
  readonly apiKeyHash: string;
  readonly status: "active" | "paused";
  readonly key: KeyGrant;
}

export interface AgentDirectory {
  findByKeyPrefix(prefix: string): Promise<AgentCredentials | null>;
  /**
   * An agent connected with OAuth, by the SHA-256 of a live access token
   * (migration 0047). The database matches the hash, so there is nothing
   * to compare here.
   */
  findByAccessTokenHash(hash: string): Promise<Omit<AgentCredentials, "apiKeyHash"> | null>;
}

/** The engine's or a person's verdict, as stored. */
export interface StoredDecision {
  readonly outcome: Outcome;
  readonly checks: readonly DecisionCheck[];
}

/** An FX quote as stored (ADR 0008). */
export interface StoredQuote extends FxQuote {
  readonly id: string;
}

/** A spend intent as stored, with its latest decision. */
export interface StoredIntent {
  readonly id: IntentId;
  readonly agentId: AgentId;
  readonly mandateId: MandateId | null;
  readonly idempotencyKey: string;
  readonly requestHash: string;
  readonly rail: Rail;
  readonly amount: Money;
  readonly merchant: string | null;
  readonly payeeId: PayeeId | null;
  readonly task: string;
  readonly reason: string;
  readonly status: IntentStatus;
  /** null only while the status is `evaluating` (ADR 0007, 2.6). */
  readonly decision: StoredDecision | null;
  /** Card intents: the locked quote, or else the newest. null if never quoted. */
  readonly fx: StoredQuote | null;
  readonly createdAt: Instant;
  /**
   * A repeating payment's standing approval, in the intent's currency (0043):
   * it replaces the approval threshold for this one payment. None otherwise.
   */
  readonly standingApproval?: Money | null;
  /** An owner's yes to this repeating payment date past some limits (0048, unit 61). */
  readonly ownerPass?: OwnerPass | null;
  /** The owner who confirmed the bank's name for this payee at set-up (unit 68, rule 2). */
  readonly payeeConfirmedBy?: string | null;
}

export interface NewIntent {
  readonly agentId: AgentId;
  readonly mandateId: MandateId | null;
  readonly idempotencyKey: string;
  readonly requestHash: string;
  readonly rail: Rail;
  readonly amount: Money;
  readonly merchant: string | null;
  readonly payeeId: PayeeId | null;
  readonly task: string;
  readonly reason: string;
  /** The same "now" the decision used, so budget windows and the row agree. */
  readonly createdAt: Instant;
  /** Every status the intent passes through, in order; the last is where it ends. */
  readonly path: readonly IntentStatus[];
  /** null when the path ends at `evaluating`: the decision comes later. */
  readonly decision: StoredDecision | null;
  /** Written with the intent; already locked when the decision approves. */
  readonly quote: FxQuote | null;
  /** The API key that asked (0030), for its per-day limit. None for a person or a card issuer. */
  readonly apiKeyId?: string | null;
  /** The person who prepared it on the payments desk (0028). None for an agent's own payment. */
  readonly preparedBy?: string | null;
  /** A repeating payment's standing approval (0043). Only with preparedBy. */
  readonly standingApproval?: Money | null;
  /** An owner's yes past some limits (0048). Only with a standing approval. */
  readonly ownerPass?: OwnerPass | null;
  /** Who confirmed the payee's bank name at set-up (unit 68). Only with a standing approval. */
  readonly payeeConfirmedBy?: string | null;
}

/** Where a payment goes: a card merchant, or a saved payee. */
export type PaymentTarget =
  | { readonly merchant: string; readonly payeeId?: undefined }
  | { readonly payeeId: PayeeId; readonly merchant?: undefined };

/** What the anomaly checks need from the agent's history (ADR 0007, 2.3). */
export interface PaymentHistory {
  /** Earlier committed payments to the target in this currency, newest first, at most `limit`. */
  readonly priorAmounts: readonly Money[];
  /** Committed or awaiting-approval intents for the same target and amount since `since`. */
  readonly duplicatesInWindow: number;
}

/** A cached Claude verdict (migration 0010). */
export interface CachedIntentCheck {
  readonly verdict: "consistent" | "unclear" | "inconsistent";
  readonly reason: string;
  readonly model: string;
}

/**
 * What one key has asked for since a Lagos midnight, approved or still
 * waiting (ADR 0018, 4.1). Blocked, rejected, expired and failed payments do
 * not count: no money moved and none will.
 */
export interface KeySpend {
  /** Naira payments, plus dollar payments at their stored quote, in kobo. */
  readonly nairaMinor: bigint;
  /** Dollar payments with no stored quote yet, in cents. */
  readonly unquotedUsdMinor: bigint;
}

/**
 * An agent as a decision sees it. `desk` is the workspace's payments desk
 * (migration 0028): people prepare its payments, so a workspace pause does
 * not hold them (ADR 0018, 7, assumption 2).
 */
export interface LockedAgent extends AgentState {
  readonly desk: boolean;
}

/** Everything SubmitSpendIntent reads and writes, inside one transaction. */
export interface IntentTransaction {
  /** Lock the agent's row until commit; null if no such agent in this workspace. */
  lockAgent(agentId: AgentId): Promise<LockedAgent | null>;
  /** The workspace's pause at `now` (app.pause_state, 0020); null when it is running. */
  pauseState(now: Instant): Promise<PauseState | null>;
  /**
   * What rule 13 needs (ADR 0016): the newest approval ladder, the night
   * flag of the mandate judged (false with none), and, for a saved payee,
   * whether a payment to it has settled and when its bank details changed.
   */
  personRuleFacts(mandateId: MandateId | null, payeeId: PayeeId | null): Promise<PersonRuleFacts>;
  findByIdempotencyKey(agentId: AgentId, key: string): Promise<StoredIntent | null>;
  /**
   * The mandate the policy should judge: the highest version that has
   * started, or, if none has, the highest version. null if the agent has
   * never had one. With a currency, only that currency's rule set counts:
   * an agent may keep one rule set per currency (the desk keeps two).
   */
  mandateInForce(agentId: AgentId, now: Instant, currency?: Currency): Promise<Mandate | null>;
  /** null if no such payee in this workspace. */
  findPayee(payeeId: PayeeId): Promise<Payee | null>;
  /** This agent's intents created at or after `since`, every status, except `excluding`. */
  countRequestsSince(agentId: AgentId, since: Instant, excluding?: IntentId): Promise<number>;
  /**
   * What one key asked for at or after `since`, approved or waiting (ADR
   * 0018, 4.1). The agent's row is locked first, and a key belongs to one
   * agent, so two payments on one key are counted one after the other.
   */
  keySpendSince(keyId: string, since: Instant): Promise<KeySpend>;
  /** Sum of this agent's intents in `currency` and `window` whose money is committed. */
  committedSpend(agentId: AgentId, currency: Currency, window: PeriodWindow): Promise<Money>;
  record(intent: NewIntent): Promise<StoredIntent>;
  findIntent(agentId: AgentId, id: IntentId): Promise<StoredIntent | null>;
  /** For the anomaly checks. Never counts `excluding`. */
  paymentHistory(
    agentId: AgentId,
    target: PaymentTarget,
    amount: Money,
    duplicatesSince: Instant,
    limit: number,
    excluding: IntentId | null,
  ): Promise<PaymentHistory>;
  /** The newest cached verdict for this question created at or after `since`. */
  findCachedIntentCheck(questionHash: string, since: Instant): Promise<CachedIntentCheck | null>;
  saveIntentCheck(
    questionHash: string,
    check: CachedIntentCheck,
    createdAt: Instant,
  ): Promise<void>;
  /**
   * Move an `evaluating` intent to its final status and write its one
   * engine decision. Returns the intent as it now is.
   */
  finishEvaluation(
    intent: StoredIntent,
    status: "approved" | "awaiting_approval" | "blocked",
    decision: StoredDecision,
    quote: FxQuote | null,
  ): Promise<StoredIntent>;
}

/** What re-quoting reads and writes, in one transaction (ADR 0008, 2.7). */
export interface FxTransaction {
  /** Any intent in this workspace, with its latest decision and quote. */
  findIntentById(id: IntentId): Promise<StoredIntent | null>;
  /** Lock the agent's row until commit, as every decision does. */
  lockAgent(agentId: AgentId): Promise<AgentState | null>;
  /** This workspace's tolerance in basis points. */
  fxToleranceBps(): Promise<number>;
  /** Every quote for the intent, oldest first. */
  quotesFor(intentId: IntentId): Promise<readonly StoredQuote[]>;
  saveQuote(intentId: IntentId, quote: FxQuote): Promise<StoredQuote>;
  /**
   * Set locked_at once, if the quote is still unlocked and unexpired at `at`.
   * false if not: another request locked it, or it expired.
   */
  lockQuote(quoteId: string, at: Instant): Promise<boolean>;
  /** Append an engine decision; the intent's status is unchanged. */
  recordDecision(intentId: IntentId, decision: StoredDecision): Promise<void>;
}

export interface FxStore {
  inWorkspace<T>(workspaceId: WorkspaceId, fn: (tx: FxTransaction) => Promise<T>): Promise<T>;
}

/**
 * Where exchange rates come from (blueprint section 4: the core never knows
 * which source). Should answer within `deadlineMs`; the use case enforces it
 * anyway, and checks the answer before using it (ADR 0008, 2.4).
 */
export interface FxProvider {
  rate(deadlineMs: number): Promise<FxRate>;
}

export interface IntentStore {
  /** Run `fn` in one transaction that sees only `workspaceId`. */
  inWorkspace<T>(workspaceId: WorkspaceId, fn: (tx: IntentTransaction) => Promise<T>): Promise<T>;
}

/**
 * What Claude is told (ADR 0007, 2.4). Deliberately small: never account
 * numbers, verified names, bank codes or keys. Formatting is the adapter's.
 */
export interface IntentQuestion {
  readonly purpose: string;
  readonly rail: Rail;
  readonly amount: Money;
  /** Cards only. */
  readonly merchant: string | null;
  /** Transfers and bills only: what kind of payee, never its details. */
  readonly payee: {
    readonly kind: PayeeKind;
    readonly tags: readonly string[];
    /** Billers only: which biller, such as an electricity company. */
    readonly billerId: string | null;
  } | null;
  readonly task: string;
  readonly reason: string;
}

/**
 * Asks whether the stated task fits the mandate's purpose. An implementation
 * should answer within `deadlineMs`; the use case enforces it anyway, and
 * treats a throw as `error`. Neither ever approves anything (ADR 0007).
 */
export interface IntentChecker {
  /**
   * `onUsage` is told the tokens of each call Claude answered, whatever the
   * answer, so the spend can be counted (ADR 0015, rule 12).
   */
  check(
    question: IntentQuestion,
    deadlineMs: number,
    onUsage?: (usage: ClaudeUsage) => void,
  ): Promise<IntentCheck>;
}

/** Tokens of one Claude call. */
export interface ClaudeUsage {
  readonly model: string;
  readonly inputTokens: number;
  readonly outputTokens: number;
}

/**
 * Counts Claude spend and holds sandbox checks past the monthly limit or
 * while switched off (ADR 0015, rules 15 and 17). Live workspaces are never
 * held.
 */
export interface ClaudeMeter {
  allowed(workspaceId: WorkspaceId, monthStart: Instant): Promise<boolean>;
  record(workspaceId: WorkspaceId, usage: ClaudeUsage, ok: boolean): Promise<void>;
}

/** A month's invoice as `app.make_invoices` wrote it (migration 0026). */
export interface InvoiceToBill {
  readonly invoiceId: string;
  readonly workspaceId: WorkspaceId;
  /** The first day of the month billed, `YYYY-MM-01`. */
  readonly period: string;
  /** Naira in kobo: the plan's monthly price plus the fee per paid payment. */
  readonly totalMinor: bigint;
  readonly currency: "NGN";
}

export type BillingAnswer =
  /** The provider has it. The reference is null when there is no provider yet. */
  | { readonly kind: "issued"; readonly externalRef: string | null }
  /** The provider refused it; the invoice stays a draft to try again. */
  | { readonly kind: "refused"; readonly reason: string };

/**
 * The billing provider (ADR 0016, rule 38). Bachs sits behind this once its
 * site and the way it charges are confirmed. Until then the placeholder
 * charges nothing.
 */
export interface BillingProvider {
  /** Hands a draft invoice over. Safe to call twice for the same invoice. */
  issue(invoice: InvoiceToBill): Promise<BillingAnswer>;
}

/**
 * One line of the API request log (0030; ADR 0018, section 5). Only what an
 * operator needs to help a customer: no bodies, no query strings, no IP
 * addresses, no amounts.
 */
export interface ApiRequestEntry {
  readonly workspaceId: WorkspaceId | null;
  /** A key prefix ("ase_..."), or "person", "operator" or "anonymous". */
  readonly caller: string;
  readonly method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
  /** The path only, never the query string. */
  readonly path: string;
  readonly status: number;
  readonly errorCode: string | null;
  readonly durationMs: number;
}

export interface RequestLog {
  write(entry: ApiRequestEntry): Promise<void>;
}
