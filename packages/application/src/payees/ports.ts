/**
 * Ports for a workspace's payees as people see them (ADR 0018, 4.5; ADR 0004;
 * ADR 0016 rule 13). A payee is never edited: new bank details are a new
 * payee that names the one it replaces (migration 0022).
 */
import type { Instant, PayeeId, PayeeStatus, WorkspaceId } from "@ase/domain";

/** A bank account payee. The full account number never leaves the store. */
export interface PayeeRecord {
  readonly id: PayeeId;
  readonly label: string;
  readonly bankCode: string;
  readonly accountLast4: string;
  /** What the bank's name check returned when it was added. */
  readonly verifiedName: string;
  readonly status: PayeeStatus;
  /** When the cooling-off period ends (ADR 0004). */
  readonly activeFrom: Instant;
  readonly createdAt: Instant;
  /** The payee these details replaced; null for a payee added fresh. */
  readonly replacesPayeeId: PayeeId | null;
}

export interface NewBankPayee {
  readonly label: string;
  readonly bankCode: string;
  readonly accountNumber: string;
  readonly verifiedName: string;
  readonly addedBy: string;
  readonly replaces: PayeeId | null;
}

export type AddPayeeResult =
  | { readonly kind: "added"; readonly payee: PayeeRecord }
  /** Another live payee already has these details, or the old one was replaced first. */
  | { readonly kind: "duplicate" };

export interface PayeesTransaction {
  /** Bank account payees that are not disabled, newest first. */
  live(): Promise<readonly PayeeRecord[]>;
  /** A bank account payee in this workspace, any status. */
  one(id: PayeeId): Promise<PayeeRecord | null>;
  /** Whether this payee has these exact details. The number is compared here, never returned. */
  sameDetails(id: PayeeId, bankCode: string, accountNumber: string): Promise<boolean>;
  /** The newest ladder's hold after a bank change, in hours (rule 13). */
  bankChangeHoldHours(): Promise<number>;
  add(payee: NewBankPayee): Promise<AddPayeeResult>;
}

export interface PayeesStore {
  inWorkspace<T>(workspaceId: WorkspaceId, fn: (tx: PayeesTransaction) => Promise<T>): Promise<T>;
}

/**
 * The bank's name check: who holds this account. Null when no such account
 * exists; throws when the check could not be made.
 */
export interface AccountNameCheck {
  resolve(
    bankCode: string,
    accountNumber: string,
  ): Promise<{ readonly accountName: string } | null>;
}
