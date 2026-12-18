/**
 * Ports for reading payments (ADR 0018, 4.5): every intent of a workspace,
 * newest first, with who prepared it and the answers people gave.
 */
import type { AgentId, WorkspaceId } from "@ase/domain";
import type { HeldPaymentRecord } from "../approvals/ports";
import type { InboxCursor } from "../member/ports";
import type { StoredIntent } from "../ports";

export interface PaymentFilter {
  readonly state: StoredIntent["status"] | null;
  readonly payeeId: string | null;
  /**
   * Days as YYYY-MM-DD, both inclusive, in the workspace's own time zone
   * (the approval ladder's). The store turns them into instants.
   */
  readonly fromDay: string | null;
  readonly toDay: string | null;
}

export interface PaymentsTransaction {
  /** Newest first, strictly before `before` when given. */
  list(
    filter: PaymentFilter,
    before: InboxCursor | null,
    limit: number,
  ): Promise<readonly HeldPaymentRecord[]>;
  one(id: string): Promise<HeldPaymentRecord | null>;
  /** The workspace's payments desk (migration 0028), or null if it has none. */
  desk(): Promise<AgentId | null>;
}

export interface PaymentsStore {
  inWorkspace<T>(workspaceId: WorkspaceId, fn: (tx: PaymentsTransaction) => Promise<T>): Promise<T>;
}
