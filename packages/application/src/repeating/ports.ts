/**
 * Ports for repeating payments (migration 0042; the 15 rules Michael
 * approved on 18 December).
 */
import type {
  AgentId,
  Answerer,
  ApprovalAnswer,
  GivenAnswer,
  Instant,
  LocalDay,
  PauseReason,
  RepeatingStatus,
  RepeatingTerms,
  WorkspaceId,
} from "@ase/domain";

export type TermsState = "awaiting_approval" | "approved" | "declined" | "replaced";

export interface StoredTerms extends RepeatingTerms {
  readonly id: string;
  readonly version: number;
  readonly state: TermsState;
  readonly proposedBy: string;
  readonly createdAt: Instant;
  readonly decidedAt: Instant | null;
  /** Oldest first. */
  readonly answers: readonly GivenAnswer[];
}

export interface RepeatingRecord {
  readonly id: string;
  readonly label: string;
  readonly status: RepeatingStatus;
  readonly pauseReason: PauseReason | null;
  readonly paidCount: number;
  readonly failuresInRow: number;
  readonly createdBy: string;
  readonly createdAt: Instant;
  readonly endedAt: Instant | null;
  /** The approved terms: what runs. Null until the first version is approved. */
  readonly current: StoredTerms | null;
  /** The highest version number so far, declined ones included. */
  readonly lastVersion: number;
  /** A version waiting for approval, if any. */
  readonly pending: StoredTerms | null;
  /** The payee's name, kind and status, for the screen. */
  readonly payee: RepeatingPayee | null;
}

export interface RepeatingPayee {
  readonly id: string;
  readonly label: string;
  readonly kind: "bank_account" | "biller";
  readonly status: "cooling_off" | "active" | "disabled";
}

export interface DateAmount {
  readonly dueOn: LocalDay;
  readonly amountMinor: bigint;
  readonly setBy: string;
  readonly setAt: Instant;
}

export interface RepeatingTransaction {
  /** The desk's naira approval threshold: the owner's own line (rule 12). */
  deskThreshold(): Promise<bigint | null>;
  /** The newest ladder's single-approver maximum, in kobo. */
  singleApproverMax(): Promise<bigint>;
  /** This person's role and limit; null if not a member. */
  answerer(userId: string): Promise<Answerer | null>;
  payee(id: string): Promise<RepeatingPayee | null>;
  /** Newest first. */
  list(): Promise<readonly RepeatingRecord[]>;
  /** With `lock`, holds the row until the transaction ends. */
  find(id: string, lock?: boolean): Promise<RepeatingRecord | null>;
  create(input: {
    readonly label: string;
    readonly createdBy: string;
    readonly terms: RepeatingTerms;
    /** True: the owner's own line covers it, so it starts active. */
    readonly approved: boolean;
  }): Promise<string>;
  addTerms(input: {
    readonly repeatingId: string;
    readonly version: number;
    readonly terms: RepeatingTerms;
    readonly proposedBy: string;
    readonly approved: boolean;
  }): Promise<string>;
  setTermsState(termsId: string, state: TermsState): Promise<void>;
  addAnswer(input: {
    readonly termsId: string;
    readonly userId: string;
    readonly step: 1 | 2;
    readonly answer: ApprovalAnswer;
  }): Promise<void>;
  setStatus(
    id: string,
    status: RepeatingStatus,
    pauseReason: PauseReason | null,
    resetFailures?: boolean,
  ): Promise<void>;
  setDateAmount(input: {
    readonly repeatingId: string;
    readonly dueOn: LocalDay;
    readonly amountMinor: bigint;
    readonly setBy: string;
  }): Promise<void>;
  /** The newest amount set for each date from `from` on. */
  dateAmounts(repeatingId: string, from: LocalDay): Promise<readonly DateAmount[]>;
}

export interface RepeatingStore {
  inWorkspace<T>(
    workspaceId: WorkspaceId,
    fn: (tx: RepeatingTransaction) => Promise<T>,
  ): Promise<T>;
}

// --- The runner (migration 0043) ---------------------------------------------

/** A repeating payment the runner holds a lease on. */
export interface ClaimedRepeating {
  readonly id: string;
  readonly workspaceId: WorkspaceId;
  /** next_run_at when claimed: a wake that comes meanwhile is kept on release. */
  readonly seenNextRunAt: Instant | null;
}

export type OpenRunState = "upcoming" | "paying" | "retry_wait";
export type FinalRunState = "paid" | "failed" | "declined" | "skipped";

/** The terms a date was planned under: what to pay, to whom, as whose payment. */
export type RunTerms = Pick<
  RepeatingTerms,
  "rail" | "payeeId" | "amountKind" | "amountMinor" | "ceilingMinor"
> & { readonly id: string; readonly proposedBy: string };

export interface OpenRun {
  readonly id: string;
  readonly dueOn: LocalDay;
  readonly state: OpenRunState;
  readonly amountMinor: bigint | null;
  readonly attempts: number;
  readonly firstAttemptAt: Instant | null;
  readonly nextAttemptAt: Instant | null;
  readonly terms: RunTerms;
  /** The newest attempt's payment, if it has one yet. */
  readonly lastIntent: {
    readonly id: string;
    readonly status: string;
    readonly failureCode: string | null;
  } | null;
}

export interface RunUpdate {
  readonly state: OpenRunState | FinalRunState;
  readonly amountMinor?: bigint;
  readonly attempts?: number;
  readonly firstAttemptAt?: Instant;
  /** retry_wait only. */
  readonly nextAttemptAt?: Instant | null;
  /** failed only. */
  readonly failureCode?: string | null;
}

export interface RunnerTransaction extends Pick<
  RepeatingTransaction,
  "find" | "answerer" | "setStatus"
> {
  /** The workspace's payments desk agent, or null if it has none. */
  desk(): Promise<AgentId | null>;
  /** The date not yet finished, if any; at most one at a time. */
  openRun(repeatingId: string): Promise<OpenRun | null>;
  /** The latest date with a row, whatever its state. */
  lastDue(repeatingId: string): Promise<LocalDay | null>;
  /** The newest amount a person set for this one date, if any. */
  dateAmount(repeatingId: string, dueOn: LocalDay): Promise<bigint | null>;
  /** The desk payment made under this idempotency key, if any. */
  intentByKey(desk: AgentId, idempotencyKey: string): Promise<string | null>;
  addRun(input: {
    readonly repeatingId: string;
    readonly termsId: string;
    readonly dueOn: LocalDay;
    readonly amountMinor: bigint;
  }): Promise<string>;
  updateRun(runId: string, update: RunUpdate): Promise<void>;
  addAttempt(runId: string, attemptNo: number): Promise<void>;
  linkAttempt(runId: string, attemptNo: number, intentId: string): Promise<void>;
  setCounters(repeatingId: string, paidCount: number, failuresInRow: number): Promise<void>;
  notify(repeatingId: string, title: string, body: string): Promise<void>;
  /** When to look next (null: until something wakes it), and let go. */
  release(repeatingId: string, next: Instant | null, seen: Instant | null): Promise<void>;
}

export interface RunnerStore {
  /** Across workspaces: what is due, leased so two ticks never share one. */
  claim(limit: number, leaseMs: number, now: Instant): Promise<readonly ClaimedRepeating[]>;
  inWorkspace<T>(workspaceId: WorkspaceId, fn: (tx: RunnerTransaction) => Promise<T>): Promise<T>;
}
