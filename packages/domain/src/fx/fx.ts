/**
 * FX quotes (ADR 0008, sections 2.2 and 2.3).
 *
 * One pair only: dollars bought with naira. A rate is kobo per dollar times
 * 1,000,000 (`rateMicro`), so N1,600.00 per dollar is 160,000,000,000. Every
 * step is bigint arithmetic; nothing here touches a float or the clock.
 */
import { DomainError } from "../errors";
import { Money, MAX_MINOR } from "../money/money";
import { isInstant, instant, type Instant } from "../time/instant";

/** rate_micro is kobo per dollar times this. */
export const RATE_SCALE = 1_000_000n;
/** cents per dollar times RATE_SCALE: sell kobo = buy cents x rate_micro / this. */
export const RATE_DIVISOR = 100n * RATE_SCALE;
/** A quote can be locked for this long after it is written (blueprint: 60 s). */
export const QUOTE_TTL_MS = 60_000;
/** A rate older than this when we quote is not used (A9). */
export const MAX_RATE_AGE_MS = 60_000;
/**
 * The largest rate we accept: N10,000,000 per dollar. Far above any real
 * rate; it exists so a broken feed cannot push a naira cost past bigint.
 */
export const MAX_RATE_MICRO = 1_000_000_000_000_000n;
export const MAX_SOURCE_LENGTH = 64;
/** Basis points in one whole: 10,000 bps is 100%. */
export const BPS_PER_WHOLE = 10_000n;

export class InvalidFxInputError extends DomainError {
  readonly code = "invalid_fx_input";
}

/** What an FX provider says one dollar costs, and when that was true. */
export interface FxRate {
  readonly rateMicro: bigint;
  readonly asOf: Instant;
  /** Which provider, for the receipt ("mock" for the mock). */
  readonly source: string;
}

export interface FxQuote {
  readonly rateMicro: bigint;
  /** What the owner pays, in kobo. */
  readonly sell: Money;
  /** What the card gets, in cents: the intent's amount. */
  readonly buy: Money;
  readonly source: string;
  readonly rateAsOf: Instant;
  readonly quotedAt: Instant;
  readonly expiresAt: Instant;
  /** null until locked; set once, never undone. */
  readonly lockedAt: Instant | null;
}

export type RateProblem = "not_positive" | "too_large" | "stale" | "future" | "bad_source";

const PRINTABLE_SOURCE = /^[\x21-\x7e]+$/;

/** Why this rate cannot be used at `now`, or null if it can (ADR 0008, 2.4). */
export function rateProblem(rate: FxRate, now: Instant): RateProblem | null {
  if (typeof rate.rateMicro !== "bigint" || rate.rateMicro <= 0n) return "not_positive";
  if (rate.rateMicro > MAX_RATE_MICRO) return "too_large";
  if (!isInstant(rate.asOf) || rate.asOf > now) return "future";
  if (now - rate.asOf > MAX_RATE_AGE_MS) return "stale";
  if (
    typeof rate.source !== "string" ||
    rate.source.length > MAX_SOURCE_LENGTH ||
    !PRINTABLE_SOURCE.test(rate.source)
  ) {
    return "bad_source";
  }
  return null;
}

/** Kobo for `buyCents` at `rateMicro`, rounded up to the next kobo (A4). */
export function sellMinorFor(buyCents: bigint, rateMicro: bigint): bigint {
  if (buyCents <= 0n || rateMicro <= 0n) {
    throw new InvalidFxInputError("amount and rate must be positive");
  }
  // bigint division truncates; for positive values this is the ceiling.
  return (buyCents * rateMicro + RATE_DIVISOR - 1n) / RATE_DIVISOR;
}

/**
 * A new, unlocked quote for `buy` dollars at `rate`, valid for QUOTE_TTL_MS
 * from `now`. Throws if the rate is unusable or the naira cost would not fit
 * in bigint: callers check `rateProblem` first and treat a throw as no rate.
 */
export function quoteFor(buy: Money, rate: FxRate, now: Instant): FxQuote {
  if (buy.currency !== "USD" || buy.minor <= 0n) {
    throw new InvalidFxInputError("a quote buys a positive amount of dollars");
  }
  const problem = rateProblem(rate, now);
  if (problem !== null) throw new InvalidFxInputError(`unusable rate: ${problem}`);
  const sellMinor = sellMinorFor(buy.minor, rate.rateMicro);
  if (sellMinor > MAX_MINOR) throw new InvalidFxInputError("the naira cost is out of range");
  return Object.freeze({
    rateMicro: rate.rateMicro,
    sell: Money.of(sellMinor, "NGN"),
    buy,
    source: rate.source,
    rateAsOf: rate.asOf,
    quotedAt: now,
    expiresAt: instant(now + QUOTE_TTL_MS),
    lockedAt: null,
  });
}

/** Expired means strictly after expires_at, as the database check draws it (A6). */
export const isQuoteExpired = (quote: FxQuote, now: Instant): boolean => now > quote.expiresAt;

export type LockResult =
  | { readonly kind: "locked"; readonly quote: FxQuote }
  | { readonly kind: "quote_expired" }
  | { readonly kind: "already_locked" };

/** Lock a quote at `now`: refused if it has expired or is already locked. */
export function lockQuote(quote: FxQuote, now: Instant): LockResult {
  if (quote.lockedAt !== null) return { kind: "already_locked" };
  if (isQuoteExpired(quote, now)) return { kind: "quote_expired" };
  if (now < quote.quotedAt) throw new InvalidFxInputError("cannot lock before the quote exists");
  return { kind: "locked", quote: Object.freeze({ ...quote, lockedAt: now }) };
}

export function assertToleranceBps(bps: number): void {
  if (!Number.isSafeInteger(bps) || bps < 0 || bps > 10_000) {
    throw new InvalidFxInputError("tolerance must be whole basis points from 0 to 10,000");
  }
}

/**
 * True when `current` differs from `reference` by more than `toleranceBps`
 * of `reference`, in either direction (A5). No division:
 * |current - reference| x 10,000 > bps x reference.
 */
export function rateMovedBeyond(reference: bigint, current: bigint, toleranceBps: number): boolean {
  assertToleranceBps(toleranceBps);
  if (reference <= 0n || current <= 0n) throw new InvalidFxInputError("rates must be positive");
  const diff = current > reference ? current - reference : reference - current;
  return diff * BPS_PER_WHOLE > BigInt(toleranceBps) * reference;
}

/** Naira per dollar as an exact decimal string with 8 places: "1600.00000000". */
export function rateDecimal(rateMicro: bigint): string {
  if (rateMicro <= 0n) throw new InvalidFxInputError("rates must be positive");
  const digits = rateMicro.toString().padStart(9, "0");
  return `${digits.slice(0, -8)}.${digits.slice(-8)}`;
}
