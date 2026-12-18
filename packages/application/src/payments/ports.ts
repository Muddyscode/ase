/**
 * Ports for reading payments (ADR 0018, 4.5): every intent of a workspace,
 * newest first, with who prepared it and the answers people gave.
 */
import type { AgentId, Instant, WorkspaceId } from "@ase/domain";
import type { HeldPaymentRecord } from "../approvals/ports";
import type { InboxCursor } from "../member/ports";
import type { StoredIntent } from "../ports";

export interface PaymentFilter {
  readonly state: StoredIntent["status"] | null;
  readonly payeeId: string | null;
  readonly currency: "NGN" | "USD" | null;
  /**
   * Days as YYYY-MM-DD, both inclusive, in the workspace's own time zone
   * (the approval ladder's). The store turns them into instants.
   */
  readonly fromDay: string | null;
  readonly toDay: string | null;
}

/** One status and currency's count and sum, as the store adds them up. */
export interface StatusTotal {
  readonly status: StoredIntent["status"];
  readonly currency: "NGN" | "USD";
  readonly count: number;
  readonly amountMinor: bigint;
  /** The naira cost at locked prices; for naira payments, the amount. */
  readonly nairaMinor: bigint;
  /** Dollar payments in this line with no locked price yet. */
  readonly nairaMissing: number;
}

export interface SummaryTotals {
  /** The window's days, YYYY-MM-DD, both inclusive, in `timezone`. */
  readonly fromDay: string;
  readonly toDay: string;
  readonly timezone: string;
  /** Settled with settled_at inside the window. */
  readonly settled: readonly StatusTotal[];
  /** Every intent in the states named, whenever it started. */
  readonly open: readonly StatusTotal[];
  /** Intents in the states named that started inside the window. */
  readonly stoppedInWindow: number;
}

export interface PaymentsTransaction {
  /** Newest first, strictly before `before` when given. */
  list(
    filter: PaymentFilter,
    before: InboxCursor | null,
    limit: number,
  ): Promise<readonly HeldPaymentRecord[]>;
  one(id: string): Promise<HeldPaymentRecord | null>;
  /**
   * The figures behind GET /v1/payments/summary: the window is this ISO week
   * (Monday first) or this calendar month around `now`, in the workspace's
   * time zone.
   */
  totals(
    period: "week" | "month",
    now: Instant,
    open: readonly StoredIntent["status"][],
    stopped: readonly StoredIntent["status"][],
  ): Promise<SummaryTotals>;
  /** The workspace's payments desk (migration 0028), or null if it has none. */
  desk(): Promise<AgentId | null>;
}

export interface PaymentsStore {
  inWorkspace<T>(workspaceId: WorkspaceId, fn: (tx: PaymentsTransaction) => Promise<T>): Promise<T>;
}
