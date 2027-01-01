/**
 * Ports for branches, suppliers and bills (ADR 0021; migrations 0051 and
 * 0053).
 */
import type {
  AgentId,
  BillFacts,
  BillWait,
  EndedTry,
  Instant,
  IntentStatus,
  LocalDay,
  PassableLimit,
  Regular,
  WorkspaceId,
} from "@ase/domain";

export interface BranchRecord {
  readonly id: string;
  readonly name: string;
  readonly createdAt: Instant;
  readonly closedAt: Instant | null;
}

/** An owner's yes: one account, up to an amount a week. */
export interface SupplierTerms {
  readonly version: number;
  /** The account the owner said yes to. */
  readonly payeeId: string;
  readonly weeklyAllowanceMinor: bigint;
  readonly setBy: string;
  readonly createdAt: Instant;
  /**
   * The owner who confirmed the bank's own name for the account, so a new
   * payee skips its 24-hour wait (rule 9); null when nobody did.
   */
  readonly payeeConfirmedBy: string | null;
}

export interface SupplierRecord {
  readonly id: string;
  /** The saved payee it has now; new bank details change it. */
  readonly payeeId: string;
  /** That payee was removed, and nothing replaced it. */
  readonly payeeRemoved: boolean;
  /** Its account replaced another one, so it always waits (rule 9). */
  readonly payeeReplacesAnother: boolean;
  readonly name: string;
  readonly bankCode: string;
  readonly accountLast4: string;
  readonly verifiedName: string;
  readonly addedBy: string;
  readonly createdAt: Instant;
  readonly stoppedAt: Instant | null;
  /** The newest yes, whichever account it was for; null with none. */
  readonly terms: SupplierTerms | null;
}

export type BillStatus = "open" | "paid" | "declined" | "cancelled";

/** The latest payment made for a bill. */
export interface BillPayment {
  readonly intentId: string;
  readonly status: IntentStatus;
  readonly madeAt: Instant;
  /** False once it ended with no money sent. */
  readonly live: boolean;
  /** True when nobody was asked. */
  readonly auto: boolean;
  /** What the owner allowed a week when it was made, and what was used with it. */
  readonly weeklyAllowanceMinor: bigint;
  readonly weekUsedMinor: bigint;
  /** Who said yes to it, first to last. */
  readonly approvedBy: readonly string[];
}

export interface BillRecord extends BillFacts {
  readonly id: string;
  readonly supplierName: string;
  readonly branchName: string | null;
  readonly status: BillStatus;
  /** Rule 11: the bill it looks like, or null. */
  readonly repeatOf: string | null;
  /** Rule 14: the cancelled bill it corrects, or null. */
  readonly replacesBillId: string | null;
  readonly recordedBy: string;
  readonly createdAt: Instant;
  readonly cancelledBy: string | null;
  readonly cancelledAt: Instant | null;
  /** When it was paid or declined. */
  readonly closedAt: Instant | null;
  /** The regular bill it came from (rule 13). */
  readonly regularId: string | null;
  /** Why it isn't paid yet, if something stops it. */
  readonly waitingFor: BillWait | null;
  readonly waitingSince: Instant | null;
  readonly limitsStopping: readonly PassableLimit[];
  readonly told: number;
  readonly lookAt: Instant | null;
  readonly payment: BillPayment | null;
  /** How many payments were made for it, ended ones included. */
  readonly attempts: number;
  /** Payments that ended with no money sent, since a person last said "try again". */
  readonly tries: readonly EndedTry[];
}

/** A paid bill a person said yes to: it still holds its place in its week. */
export interface ApprovedBill {
  readonly id: string;
  readonly supplierId: string;
  readonly amountMinor: bigint;
  readonly dueOn: LocalDay;
  readonly paidOn: LocalDay;
}

/** What decides which bills pay by themselves (rule 7). */
export interface PayingRules {
  /** The supplier agent; null before the workspace has a supplier. */
  readonly agent: { readonly id: AgentId; readonly paused: boolean } | null;
  /** The "ask me above" amount of its rules; null with no naira rules in force. */
  readonly thresholdMinor: bigint | null;
  readonly singleApproverMaxMinor: bigint;
  /** Paid with nobody asked, or on its way: by supplier, then by the week's Monday. */
  readonly paidByWeek: ReadonlyMap<string, ReadonlyMap<LocalDay, bigint>>;
  readonly approved: readonly ApprovedBill[];
}

export interface RegularRecord extends Regular {
  readonly id: string;
  readonly supplierId: string;
  readonly supplierName: string;
  readonly branchId: string | null;
  readonly branchName: string | null;
  readonly setBy: string;
  readonly createdAt: Instant;
  readonly stoppedAt: Instant | null;
}

export interface NewRegular {
  readonly supplierId: string;
  readonly branchId: string | null;
  readonly amountMinor: bigint | null;
  readonly every: Regular["every"];
  readonly firstDue: LocalDay;
}

export interface PayeeNameConfirmed {
  readonly name: string;
  readonly signedInAt: Instant;
}

export interface SuppliersTransaction {
  /** Open ones first, by name. */
  branches(): Promise<readonly BranchRecord[]>;
  branch(id: string): Promise<BranchRecord | null>;
  /** Null when an open branch already has this name. */
  addBranch(name: string, by: string): Promise<BranchRecord | null>;
  closeBranch(id: string): Promise<void>;

  /** By name. */
  suppliers(): Promise<readonly SupplierRecord[]>;
  /** With `lock`, holds the supplier until the transaction ends. */
  supplier(id: string, lock?: boolean): Promise<SupplierRecord | null>;
  /**
   * Whether this is a live bank account payee of the workspace. Holds it, so
   * its details can't be replaced until the transaction ends.
   */
  livePayee(id: string): Promise<boolean>;
  /** Null when this payee is already a supplier. */
  addSupplier(payeeId: string, by: string): Promise<string | null>;
  addTerms(input: {
    readonly supplierId: string;
    readonly version: number;
    readonly payeeId: string;
    readonly weeklyAllowanceMinor: bigint;
    readonly setBy: string;
    /** The bank's name the owner confirmed, and when they had signed in (rule 9). */
    readonly confirmed: PayeeNameConfirmed | null;
  }): Promise<void>;
  stopSupplier(id: string, by: string): Promise<void>;

  /** Every open bill, in the order they are due, then recorded. */
  openBills(supplierId?: string): Promise<readonly BillRecord[]>;
  /** The latest bills that ended this way, newest first. */
  closedBills(status: Exclude<BillStatus, "open">, limit: number): Promise<readonly BillRecord[]>;
  /** What decides which bills pay by themselves, from the week `today` is in. */
  payingRules(today: LocalDay): Promise<PayingRules>;
  /** A person says "try again": earlier tries no longer count. */
  tryAgain(billId: string): Promise<void>;
  /** Everyone who has acted here, by id: a name, or an email without one. */
  people(): Promise<ReadonlyMap<string, string>>;
  /** With `lock`, holds the bill until the transaction ends. */
  bill(id: string, lock?: boolean): Promise<BillRecord | null>;
  /** Makes two requests with one key take turns, until the transaction ends. */
  lockKey(by: string, key: string): Promise<void>;
  billByKey(by: string, key: string): Promise<BillRecord | null>;
  /** The live bill of this supplier with this invoice number, if any. */
  billByInvoice(supplierId: string, invoiceNumber: string): Promise<string | null>;
  addBill(input: {
    readonly facts: BillFacts;
    readonly replacesBillId: string | null;
    readonly recordedBy: string;
    readonly key: string;
    /** The regular bill it comes from, or null. */
    readonly regularId: string | null;
  }): Promise<string>;
  cancelBill(id: string, by: string): Promise<void>;

  /** The ones not stopped, by supplier, then oldest first. */
  regulars(): Promise<readonly RegularRecord[]>;
  /** With `lock`, holds it until the transaction ends. */
  regular(id: string, lock?: boolean): Promise<RegularRecord | null>;
  regularByKey(by: string, key: string): Promise<RegularRecord | null>;
  addRegular(input: NewRegular & { readonly setBy: string; readonly key: string }): Promise<string>;
  stopRegular(id: string, by: string): Promise<void>;
  /** The runner's notes on a regular: only these change. */
  noteRegular(
    id: string,
    note: {
      readonly doneThrough?: LocalDay;
      readonly figureDue?: LocalDay;
      readonly remindedOn?: LocalDay;
    },
  ): Promise<void>;
}

export interface SuppliersStore {
  inWorkspace<T>(
    workspaceId: WorkspaceId,
    fn: (tx: SuppliersTransaction) => Promise<T>,
  ): Promise<T>;
}

/** What an open bill waits for; null clears it. */
export interface WaitNote {
  readonly waitingFor: BillWait | null;
  readonly waitingSince: Instant | null;
  readonly told: number;
  readonly lookAt: Instant | null;
  readonly limitsStopping: readonly PassableLimit[];
}

/** The supplier agent's work, inside one workspace. */
export interface SupplierRunnerTransaction extends SuppliersTransaction {
  noteBill(billId: string, note: WaitNote): Promise<void>;
  /** To the owners; with `recorders`, to the payers too. */
  notify(input: {
    readonly supplierId: string;
    readonly billId: string | null;
    readonly title: string;
    readonly body: string;
    readonly recorders: boolean;
  }): Promise<void>;
  /** The account the bill's latest payment was made to. */
  paymentPayee(billId: string): Promise<string | null>;
  /** Whether this person may still record bills here. */
  mayRecord(userId: string): Promise<boolean>;
  /** Lets go of the workspace and says when to look next; null: when something changes. */
  release(next: Instant | null, seen: Instant | null): Promise<void>;
}

export interface ClaimedWorkspace {
  readonly workspaceId: WorkspaceId;
  readonly seenNextRunAt: Instant | null;
}

export interface SupplierRunnerStore {
  /** Workspaces with something due, each under a lease. */
  claim(limit: number, leaseMs: number, now: Instant): Promise<readonly ClaimedWorkspace[]>;
  inWorkspace<T>(
    workspaceId: WorkspaceId,
    fn: (tx: SupplierRunnerTransaction) => Promise<T>,
  ): Promise<T>;
}
