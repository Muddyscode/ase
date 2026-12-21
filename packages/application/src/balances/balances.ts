/**
 * Runway from a typed balance (Michael, 18 December). The newest balance in
 * a currency, divided by what was paid in that currency per month at the
 * recent pace. Each currency stands alone, so no exchange rate is guessed.
 */
import type { Instant } from "@ase/domain";
import type { Clock } from "../ports";
import type { Member } from "../member/ports";
import type { BalanceCurrency, BalancesStore, RecentSpend, TypedBalanceRecord } from "./ports";

/** The pace of spending is read over this many days. */
export const RUNWAY_WINDOW_DAYS = 90;
/** A month, for runway, is 30 days. */
export const RUNWAY_MONTH_DAYS = 30;
/** A typed balance older than this is shown as out of date. */
export const BALANCE_STALE_DAYS = 30;
/** The largest figure the database takes (0041). */
export const BALANCE_MAX_MINOR = 1_000_000_000_000_000n;

const DAY_MS = 24 * 60 * 60 * 1000;

export interface Runway {
  /** What a month costs at the recent pace. */
  readonly monthlyMinor: bigint;
  /** Days the pace was read over. */
  readonly basisDays: number;
  /** Months the balance lasts, to one decimal, rounded down; null when nothing was paid. */
  readonly months: number | null;
}

export interface BalanceView extends TypedBalanceRecord {
  readonly stale: boolean;
  readonly runway: Runway;
}

const seesMoney = (member: Member) => member.role !== "developer";

/** Pure: months a balance lasts at a pace, rounded down to one decimal. */
export function runwayFor(balanceMinor: bigint, spend: RecentSpend | undefined): Runway {
  const days = Math.max(1, spend?.days ?? RUNWAY_WINDOW_DAYS);
  const paid = spend?.paidMinor ?? 0n;
  const monthly = (paid * BigInt(RUNWAY_MONTH_DAYS)) / BigInt(days);
  if (monthly <= 0n) return { monthlyMinor: 0n, basisDays: days, months: null };
  // Tenths of a month, in whole numbers, so no rounding up ever flatters it.
  const tenths = (balanceMinor * 10n) / monthly;
  return { monthlyMinor: monthly, basisDays: days, months: Number(tenths) / 10 };
}

const view = (b: TypedBalanceRecord, spend: readonly RecentSpend[], now: Instant): BalanceView => ({
  ...b,
  stale: now - b.typedAt > BALANCE_STALE_DAYS * DAY_MS,
  runway: runwayFor(
    b.amountMinor,
    spend.find((s) => s.currency === b.currency),
  ),
});

export type ListBalancesOutcome =
  | { readonly kind: "forbidden" }
  | { readonly kind: "balances"; readonly items: readonly BalanceView[] };

export function listBalances(store: BalancesStore, clock: Clock) {
  return async (member: Member): Promise<ListBalancesOutcome> => {
    if (!seesMoney(member)) return { kind: "forbidden" };
    const now = clock.now();
    return store.inWorkspace(member.workspaceId, async (tx) => {
      const latest = await tx.latest();
      const spend = latest.length === 0 ? [] : await tx.recentSpend(now, RUNWAY_WINDOW_DAYS);
      return { kind: "balances", items: latest.map((b) => view(b, spend, now)) };
    });
  };
}

export type TypeBalanceOutcome =
  | { readonly kind: "forbidden" }
  | { readonly kind: "out_of_range" }
  | { readonly kind: "typed"; readonly balance: BalanceView };

export function typeBalance(store: BalancesStore, clock: Clock) {
  return async (
    member: Member,
    currency: BalanceCurrency,
    amountMinor: bigint,
  ): Promise<TypeBalanceOutcome> => {
    if (!seesMoney(member)) return { kind: "forbidden" };
    if (amountMinor < 0n || amountMinor > BALANCE_MAX_MINOR) return { kind: "out_of_range" };
    const now = clock.now();
    return store.inWorkspace(member.workspaceId, async (tx) => {
      const typed = await tx.type(member.userId, currency, amountMinor);
      const spend = await tx.recentSpend(now, RUNWAY_WINDOW_DAYS);
      return { kind: "typed", balance: view(typed, spend, now) };
    });
  };
}
