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
import { rateProblem, sellMinorFor, type Instant, type Money } from "@ase/domain";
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
