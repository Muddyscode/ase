import { DomainError } from "../errors";

/**
 * Currencies Àṣẹ handles (blueprint: NGN and USD only), with how many
 * minor-unit digits each has: 100 kobo to the naira, 100 cents to the dollar.
 */
const CURRENCIES = {
  NGN: { exponent: 2 },
  USD: { exponent: 2 },
} as const;

export type Currency = keyof typeof CURRENCIES;

export const SUPPORTED_CURRENCIES: readonly Currency[] = Object.freeze(
  Object.keys(CURRENCIES) as Currency[],
);

export class UnsupportedCurrencyError extends DomainError {
  readonly code = "unsupported_currency";

  constructor(readonly currency: unknown) {
    super(`Unsupported currency: ${String(currency)}`);
  }
}

export function isCurrency(value: unknown): value is Currency {
  return typeof value === "string" && Object.hasOwn(CURRENCIES, value);
}

export function assertCurrency(value: unknown): asserts value is Currency {
  if (!isCurrency(value)) {
    throw new UnsupportedCurrencyError(value);
  }
}

/** Number of digits after the decimal point, e.g. 2 for NGN (kobo). */
export function minorUnitExponent(currency: Currency): number {
  return CURRENCIES[currency].exponent;
}
