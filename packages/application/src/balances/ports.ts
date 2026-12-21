/**
 * Ports for a balance a person types in, for runway (migration 0041).
 * Àṣẹ can't read a bank balance yet, so the newest typed figure per currency
 * stands in for it, with who typed it and when.
 */
import type { Instant, WorkspaceId } from "@ase/domain";

export type BalanceCurrency = "NGN" | "USD";

export interface TypedBalanceRecord {
  readonly currency: BalanceCurrency;
  readonly amountMinor: bigint;
  readonly typedBy: string;
  /** The person's name, when the workspace knows it. */
  readonly typedByName: string | null;
  readonly typedAt: Instant;
}

/** What was paid in one currency over a recent window of days. */
export interface RecentSpend {
  readonly currency: BalanceCurrency;
  readonly paidMinor: bigint;
  /** How many days the window covers: 90, or fewer for a young workspace. */
  readonly days: number;
}

export interface BalancesTransaction {
  /** The newest typed balance in each currency, naira first. */
  latest(): Promise<TypedBalanceRecord[]>;
  /** Settled payments in each currency over the last `days` days before `now`. */
  recentSpend(now: Instant, days: number): Promise<RecentSpend[]>;
  type(userId: string, currency: BalanceCurrency, amountMinor: bigint): Promise<TypedBalanceRecord>;
}

export interface BalancesStore {
  inWorkspace<T>(workspaceId: WorkspaceId, fn: (tx: BalancesTransaction) => Promise<T>): Promise<T>;
}
