/**
 * Money for the landing page demo. Same rule as the product: bigint minor
 * units (cents, kobo), never floats; formatting happens only here, at the edge.
 */
export type DemoCurrency = "USD" | "NGN";

const SYMBOL: Record<DemoCurrency, string> = { USD: "$", NGN: "₦" };

function group(whole: bigint): string {
  return whole.toString().replace(/\B(?=(\d{3})+(?!\d))/g, ",");
}

/** 5000n USD -> "$50.00"; 7692000n NGN -> "₦76,920.00". */
export function formatMinor(minor: bigint, currency: DemoCurrency): string {
  const sign = minor < 0n ? "-" : "";
  const abs = minor < 0n ? -minor : minor;
  const fraction = (abs % 100n).toString().padStart(2, "0");
  return `${sign}${SYMBOL[currency]}${group(abs / 100n)}.${fraction}`;
}

/** A rate held as kobo per US dollar: 153840n -> "₦1,538.40/$". */
export function formatRate(koboPerDollar: bigint): string {
  return `${formatMinor(koboPerDollar, "NGN")}/$`;
}

/**
 * The naira (in kobo) that buys `cents` US cents at `koboPerDollar`,
 * rounded half up to the nearest kobo.
 */
export function nairaFor(cents: bigint, koboPerDollar: bigint): bigint {
  if (cents < 0n || koboPerDollar <= 0n) throw new RangeError("amount and rate must be positive");
  return (cents * koboPerDollar + 50n) / 100n;
}
