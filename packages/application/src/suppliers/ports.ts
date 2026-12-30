/**
 * Ports for branches, suppliers and bills (ADR 0021; migration 0051).
 */
import type { BillFacts, Instant, WorkspaceId } from "@ase/domain";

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
}

export interface SupplierRecord {
  readonly id: string;
  /** The saved payee it has now; new bank details change it. */
  readonly payeeId: string;
  /** That payee was removed, and nothing replaced it. */
  readonly payeeRemoved: boolean;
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

export type BillStatus = "open" | "cancelled";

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
  }): Promise<void>;
  stopSupplier(id: string, by: string): Promise<void>;

  /** Every open bill, in the order they are due, then recorded. */
  openBills(supplierId?: string): Promise<readonly BillRecord[]>;
  /** The latest cancelled bills, newest first. */
  cancelledBills(limit: number): Promise<readonly BillRecord[]>;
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
  }): Promise<string>;
  cancelBill(id: string, by: string): Promise<void>;
}

export interface SuppliersStore {
  inWorkspace<T>(
    workspaceId: WorkspaceId,
    fn: (tx: SuppliersTransaction) => Promise<T>,
  ): Promise<T>;
}
