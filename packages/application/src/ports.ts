/**
 * Ports: what the use cases need from the outside world (ADR 0006, 2.1).
 * Adapters implement them; apps wire them in. Nothing here does I/O.
 */
import type {
  AgentId,
  AgentState,
  CheckResult,
  Currency,
  Instant,
  IntentId,
  IntentStatus,
  Mandate,
  MandateId,
  Money,
  Outcome,
  Payee,
  PayeeId,
  PeriodWindow,
  Rail,
  WorkspaceId,
} from "@ase/domain";

export interface Clock {
  now(): Instant;
}

/** SHA-256 and a constant-time comparison, for agent keys. */
export interface KeyHasher {
  sha256Hex(text: string): string;
  /** Constant time for equal-length inputs. */
  equal(a: string, b: string): boolean;
}

/** What the database knows about a key prefix (migration 0009). */
export interface AgentCredentials {
  readonly agentId: AgentId;
  readonly workspaceId: WorkspaceId;
  readonly apiKeyHash: string;
  readonly status: "active" | "paused";
}

export interface AgentDirectory {
  findByKeyPrefix(prefix: string): Promise<AgentCredentials | null>;
}

/** The engine's or a person's verdict, as stored. */
export interface StoredDecision {
  readonly outcome: Outcome;
  readonly checks: readonly CheckResult[];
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
  readonly decision: StoredDecision;
  readonly createdAt: Instant;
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
  readonly decision: StoredDecision;
}

/** Everything SubmitSpendIntent reads and writes, inside one transaction. */
export interface IntentTransaction {
  /** Lock the agent's row until commit; null if no such agent in this workspace. */
  lockAgent(agentId: AgentId): Promise<AgentState | null>;
  findByIdempotencyKey(agentId: AgentId, key: string): Promise<StoredIntent | null>;
  /**
   * The mandate the policy should judge: the highest version that has
   * started, or, if none has, the highest version. null if the agent has
   * never had one.
   */
  mandateInForce(agentId: AgentId, now: Instant): Promise<Mandate | null>;
  /** null if no such payee in this workspace. */
  findPayee(payeeId: PayeeId): Promise<Payee | null>;
  /** This agent's intents created at or after `since`, every status. */
  countRequestsSince(agentId: AgentId, since: Instant): Promise<number>;
  /** Sum of this agent's intents in `currency` and `window` whose money is committed. */
  committedSpend(agentId: AgentId, currency: Currency, window: PeriodWindow): Promise<Money>;
  record(intent: NewIntent): Promise<StoredIntent>;
  findIntent(agentId: AgentId, id: IntentId): Promise<StoredIntent | null>;
}

export interface IntentStore {
  /** Run `fn` in one transaction that sees only `workspaceId`. */
  inWorkspace<T>(workspaceId: WorkspaceId, fn: (tx: IntentTransaction) => Promise<T>): Promise<T>;
}
