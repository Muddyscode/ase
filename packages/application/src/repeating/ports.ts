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
  OwnerPass,
  PassableLimit,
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
  /** The owner's yes to the bank's name for the payee (unit 68, rule 2). */
  readonly payeeConfirmed: PayeeConfirmation | null;
}

/**
 * The owner read the bank's name for the payee, said it is who they mean to
 * pay, and had signed in just before. It spares the payment a new payee's
 * waiting time (unit 68, rule 2). Kept with the terms, as proof.
 */
export interface PayeeConfirmation {
  readonly name: string;
  readonly by: string;
  readonly signedInAt: Instant;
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
  /** The account holder's name from the bank's name check. Null for a biller, which has none. */
  readonly verifiedName: string | null;
  /** Its bank details replaced another payee's: those always wait (rule 13). */
  readonly replacesAnother: boolean;
}

export interface DateAmount {
  readonly dueOn: LocalDay;
  readonly amountMinor: bigint;
  readonly setBy: string;
  readonly setAt: Instant;
}

/** The open date a limit stops, with any owner's yes (0048, unit 61). */
export interface LimitCheck {
  readonly runId: string;
  readonly dueOn: LocalDay;
  readonly state: "upcoming" | "held";
  /** The passable limits that stop it. */
  readonly limits: readonly PassableLimit[];
  /** What an owner said yes to, for the amount it would pay now: none if that went up since. */
  readonly passed: readonly PassableLimit[];
  readonly passedBy: string | null;
  readonly heldSince: Instant | null;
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
    readonly payeeConfirmed: PayeeConfirmation | null;
  }): Promise<string>;
  addTerms(input: {
    readonly repeatingId: string;
    readonly version: number;
    readonly terms: RepeatingTerms;
    readonly proposedBy: string;
    readonly approved: boolean;
    readonly payeeConfirmed: PayeeConfirmation | null;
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
  /** The open date, when a limit an owner can pass stops it (unit 61). */
  limitCheck(repeatingId: string): Promise<LimitCheck | null>;
  /**
   * An owner's yes past the limits stopping one date (0048's
   * app.pass_repeating_date, which checks the owner again and wakes the runner).
   */
  passDate(
    userId: string,
    runId: string,
  ): Promise<
    | { readonly kind: "passed"; readonly limits: readonly PassableLimit[] }
    | { readonly kind: "not_owner" }
    | { readonly kind: "not_open" }
  >;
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

export type OpenRunState = "upcoming" | "held" | "paying" | "retry_wait";
export type FinalRunState = "paid" | "failed" | "declined" | "skipped";

/** The terms a date was planned under: what to pay, to whom, as whose payment. */
export type RunTerms = Pick<
  RepeatingTerms,
  "rail" | "payeeId" | "amountKind" | "amountMinor" | "ceilingMinor"
> & {
  readonly id: string;
  readonly proposedBy: string;
  /** Who confirmed the payee's bank name at set-up, if anyone (unit 68, rule 2). */
  readonly payeeConfirmedBy: string | null;
};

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
    /** Its latest decision's checks, to tell a limit from anything else (unit 61). */
    readonly checks: readonly {
      readonly rule: string;
      readonly outcome: string;
      readonly code: string | null;
    }[];
  } | null;
  /** When the reminder the day before went (rule 6). */
  readonly remindedAt: Instant | null;
  /** Unit 61: since when a limit has held it, and when owners last heard. */
  readonly heldSince: Instant | null;
  readonly heldNoticeAt: Instant | null;
  /** The passable limits that stop it, at the check three days before or on the day. */
  readonly limitsStopping: readonly PassableLimit[];
  /**
   * An owner's yes past some limits, for this date only and up to the amount
   * they saw (unit 68): a higher one asks again.
   */
  readonly pass: (OwnerPass & { readonly upToMinor: bigint }) | null;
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
  readonly remindedAt?: Instant;
  readonly heldSince?: Instant;
  readonly heldNoticeAt?: Instant;
  readonly limitsStopping?: readonly PassableLimit[] | null;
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
