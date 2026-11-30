/**
 * Decimal-string conversion for the edges (API in, API out). Strings and
 * bigints only: no Number, no float, at any step.
 * Locale display such as "₦1,500.50" is UI work and does not live here.
 */
import { DomainError } from "../errors";
import { assertCurrency, minorUnitExponent, type Currency } from "./currency";
import { Money } from "./money";

export class InvalidDecimalError extends DomainError {
  readonly code = "invalid_decimal";

  constructor(
    readonly input: unknown,
    reason: string,
  ) {
    super(`Invalid decimal amount ${JSON.stringify(input)}: ${reason}`);
  }
}

const DECIMAL = /^(-?)(\d+)(?:\.(\d+))?$/;

/**
 * The longest valid amount is 21 characters ("-92233720368547758.08"). Inputs
 * far beyond that are refused before any parsing, so a megabyte of digits
 * from an API caller costs nothing (BigInt parsing grows faster than linear).
 */
export const MAX_DECIMAL_LENGTH = 64;

/**
 * Parse "1500.50" into Money(150050n, "NGN"). Strict (ADR 0002, A3): digits,
 * an optional leading minus, an optional fraction no longer than the
 * currency allows. More decimals are rejected, never rounded.
 */
export function parseDecimal(input: string, currency: Currency): Money {
  assertCurrency(currency);
  if (typeof input !== "string") {
    throw new InvalidDecimalError(input, "expected a string");
  }
  if (input.length > MAX_DECIMAL_LENGTH) {
    throw new InvalidDecimalError(
      `${input.slice(0, 24)}...`,
      `longer than ${MAX_DECIMAL_LENGTH} characters`,
    );
  }
  const match = DECIMAL.exec(input);
  if (match === null) {
    throw new InvalidDecimalError(input, "expected digits with an optional '.' and fraction");
  }
  const [, minus = "", whole = "", fraction = ""] = match;
  const exponent = minorUnitExponent(currency);
  if (fraction.length > exponent) {
    throw new InvalidDecimalError(
      input,
      `${currency} has ${exponent} decimal places; refusing to round`,
    );
  }
  const minor = BigInt(whole + fraction.padEnd(exponent, "0"));
  return Money.of(minus === "-" ? -minor : minor, currency);
}

/** Money(150050n, "NGN") to "1500.50". Always shows every minor digit. */
export function toDecimalString(money: Money): string {
  const exponent = minorUnitExponent(money.currency);
  const negative = money.minor < 0n;
  const digits = (negative ? -money.minor : money.minor).toString().padStart(exponent + 1, "0");
  const whole = digits.slice(0, digits.length - exponent);
  const fraction = digits.slice(digits.length - exponent);
  const body = exponent === 0 ? whole : `${whole}.${fraction}`;
  return negative ? `-${body}` : body;
}
