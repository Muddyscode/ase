/**
 * A key's per-payment limit (ADR 0017 D2 a; ADR 0018, 4.1; rule 41).
 *
 * Checked before the decision engine: a payment above the limit is refused
 * and never recorded. Limits are in naira. A dollar payment is compared at
 * the rate asked for in step 0, rounded up to the next kobo, as the quote
 * would be. With no usable rate the limit cannot be compared, so the payment
 * goes on to the engine, whose `fx_rate` check already sends it to a person.
 *
 * A key's limit only makes things stricter: the mandate and the approval
 * ladder still apply on top.
 */
import { instant, Money, rateProblem, sellMinorFor, type Instant } from "@ase/domain";
import type { KeySpend } from "../ports";
import type { RateAnswer } from "./decide";

export interface OverKeyLimit {
  /** The key's limit, in kobo. */
  readonly limitMinor: bigint;
  /** What this payment costs in naira, in kobo. */
  readonly amountMinor: bigint;
}

/** Null when the payment is within the limit, or the limit cannot be compared. */
export function overPerPaymentLimit(
  limitMinor: bigint | null,
  amount: Money,
  rate: RateAnswer,
  now: Instant,
): OverKeyLimit | null {
  if (limitMinor === null) return null;
  const naira = inNaira(amount, rate, now);
  if (naira === null || naira <= limitMinor) return null;
  return { limitMinor, amountMinor: naira };
}

function inNaira(amount: Money, rate: RateAnswer, now: Instant): bigint | null {
  if (amount.currency === "NGN") return amount.minor;
  if (rate.rate === undefined || rateProblem(rate.rate, now) !== null) return null;
  return sellMinorFor(amount.minor, rate.rate.rateMicro);
}

const HOUR_MS = 3_600_000;
const DAY_MS = 86_400_000;

/**
 * Midnight in Lagos (UTC+1 all year, no summer time) of the instant's Lagos
 * day. A key's per-day limit counts from here (ADR 0018, 4.1).
 */
export const lagosDayStart = (now: Instant): Instant =>
  instant(Math.floor((now + HOUR_MS) / DAY_MS) * DAY_MS - HOUR_MS);

/**
 * A key's per-day limit (ADR 0018, 4.1; rule 41). The payment is refused
 * when what the key asked for today, plus this payment, is above the limit.
 *
 * Dollar payments with no quote, and this payment if it is in dollars, are
 * compared at the rate asked for in step 0, rounded up. With no usable rate
 * they cannot be compared: today's unquoted dollars are left out, and a
 * dollar payment goes on to the engine, whose `fx_rate` check already sends
 * it to a person.
 */
export function overPerDayLimit(
  limitMinor: bigint | null,
  spent: KeySpend,
  amount: Money,
  rate: RateAnswer,
  now: Instant,
): OverKeyLimit | null {
  if (limitMinor === null) return null;
  const naira = inNaira(amount, rate, now);
  if (naira === null) return null;
  const earlierUsd =
    spent.unquotedUsdMinor === 0n
      ? 0n
      : (inNaira(Money.of(spent.unquotedUsdMinor, "USD"), rate, now) ?? 0n);
  const total = spent.nairaMinor + earlierUsd + naira;
  if (total <= limitMinor) return null;
  return { limitMinor, amountMinor: total };
}
