import { DomainError } from "../errors";
import { assertCurrency, type Currency } from "./currency";

/** Postgres bigint range (ADR 0002, A2). Amounts outside it are rejected. */
export const MAX_MINOR = 9_223_372_036_854_775_807n;
export const MIN_MINOR = -9_223_372_036_854_775_808n;

export class InvalidAmountError extends DomainError {
  readonly code = "invalid_amount";

  constructor(readonly value: unknown) {
    super(`Money amounts must be bigint minor units, got ${typeof value}`);
  }
}

export class AmountOutOfRangeError extends DomainError {
  readonly code = "amount_out_of_range";

  constructor(readonly minor: bigint) {
    super(`Amount ${minor} is outside the 64-bit range money is stored in`);
  }
}

export class CurrencyMismatchError extends DomainError {
  readonly code = "currency_mismatch";

  constructor(
    readonly left: Currency,
    readonly right: Currency,
  ) {
    super(`Cannot combine ${left} with ${right}`);
  }
}

export class InvalidAllocationError extends DomainError {
  readonly code = "invalid_allocation";
}

/**
 * An amount of one currency, in whole minor units (kobo, cents).
 * Immutable: every operation returns a new Money. Never a float.
 */
export class Money {
  private constructor(
    readonly minor: bigint,
    readonly currency: Currency,
  ) {
    Object.freeze(this);
  }

  /** The only way in: validates type, currency and range. */
  static of(minor: bigint, currency: Currency): Money {
    if (typeof minor !== "bigint") {
      throw new InvalidAmountError(minor);
    }
    assertCurrency(currency);
    if (minor > MAX_MINOR || minor < MIN_MINOR) {
      throw new AmountOutOfRangeError(minor);
    }
    return new Money(minor, currency);
  }

  static zero(currency: Currency): Money {
    return Money.of(0n, currency);
  }

  plus(other: Money): Money {
    this.assertSameCurrency(other);
    return Money.of(this.minor + other.minor, this.currency);
  }

  minus(other: Money): Money {
    this.assertSameCurrency(other);
    return Money.of(this.minor - other.minor, this.currency);
  }

  negate(): Money {
    return Money.of(-this.minor, this.currency);
  }

  abs(): Money {
    return this.minor < 0n ? this.negate() : this;
  }

  /** Multiply by a whole number. There is deliberately no float multiply. */
  times(factor: bigint): Money {
    if (typeof factor !== "bigint") {
      throw new InvalidAmountError(factor);
    }
    return Money.of(this.minor * factor, this.currency);
  }

  isZero(): boolean {
    return this.minor === 0n;
  }

  isPositive(): boolean {
    return this.minor > 0n;
  }

  isNegative(): boolean {
    return this.minor < 0n;
  }

  equals(other: Money): boolean {
    return this.currency === other.currency && this.minor === other.minor;
  }

  /** -1, 0 or 1. Throws on different currencies: they are not comparable. */
  compare(other: Money): -1 | 0 | 1 {
    this.assertSameCurrency(other);
    if (this.minor < other.minor) return -1;
    if (this.minor > other.minor) return 1;
    return 0;
  }

  greaterThan(other: Money): boolean {
    return this.compare(other) === 1;
  }

  lessThan(other: Money): boolean {
    return this.compare(other) === -1;
  }

  /**
   * Split by ratios without losing or inventing a minor unit.
   *
   * Largest-remainder method: each share is first rounded down, then the
   * leftover units go one each to the shares that lost the most in rounding
   * (ties to the earliest share). So every part is its exact share rounded
   * either down or up, never further, and the parts always sum to this amount.
   */
  allocate(ratios: readonly bigint[]): Money[] {
    if (ratios.length === 0) {
      throw new InvalidAllocationError("Allocation needs at least one ratio");
    }
    let total = 0n;
    for (const ratio of ratios) {
      if (typeof ratio !== "bigint" || ratio < 0n) {
        throw new InvalidAllocationError("Allocation ratios must be non-negative bigints");
      }
      total += ratio;
    }
    if (total === 0n) {
      throw new InvalidAllocationError("Allocation ratios must not all be zero");
    }

    // Work on the absolute value so the remainder rule is the same for refunds.
    const sign = this.minor < 0n ? -1n : 1n;
    const amount = this.minor * sign;

    const shares = ratios.map((ratio) => (amount * ratio) / total); // bigint division rounds down
    const lost = ratios.map((ratio) => (amount * ratio) % total); // what each share lost, in 1/total units
    let leftover = amount - shares.reduce((sum, share) => sum + share, 0n);

    // Biggest loss first; ties go to the earliest share. The leftover is
    // always smaller than the number of shares that lost anything, so every
    // share that gets a unit really was rounded down. Zero-ratio shares lose
    // nothing and so never get a unit.
    const order = ratios
      .map((_, index) => index)
      .sort((a, b) => {
        const la = lost[a] ?? 0n;
        const lb = lost[b] ?? 0n;
        if (la !== lb) return la > lb ? -1 : 1;
        return a - b;
      });
    for (const index of order) {
      if (leftover === 0n) break;
      shares[index] = (shares[index] ?? 0n) + 1n;
      leftover -= 1n;
    }
    if (leftover !== 0n) {
      // Unreachable by the arithmetic above; refuse rather than lose money.
      throw new InvalidAllocationError("Allocation left an undistributed remainder");
    }

    return shares.map((share) => Money.of(share * sign, this.currency));
  }

  /** Split into `parts` near-equal amounts (earliest parts get any extra unit). */
  split(parts: number): Money[] {
    if (!Number.isSafeInteger(parts) || parts < 1) {
      throw new InvalidAllocationError("Split needs a whole number of parts, at least 1");
    }
    return this.allocate(Array.from({ length: parts }, () => 1n));
  }

  toString(): string {
    return `${this.minor} ${this.currency} minor units`;
  }

  private assertSameCurrency(other: Money): void {
    if (this.currency !== other.currency) {
      throw new CurrencyMismatchError(this.currency, other.currency);
    }
  }
}
