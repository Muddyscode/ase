/**
 * Money at the agent's edge: decimal text in, minor units out, and back.
 * Strings and bigint only; a float never touches an amount.
 */
const SYMBOL = { USD: "$", NGN: "N" } as const;
export type WireCurrency = keyof typeof SYMBOL;

/** "20", "20.5" or "20.00" to "2000". null if it is not a positive amount with at most 2 decimals. */
export function toMinor(amount: string): string | null {
  const m = /^(\d{1,15})(?:\.(\d{1,2}))?$/.exec(amount.trim());
  if (m === null) return null;
  const minor = BigInt(m[1] as string) * 100n + BigInt((m[2] ?? "").padEnd(2, "0"));
  return minor > 0n ? minor.toString() : null;
}

/** "2000", USD to "$20.00"; "100000000", NGN to "N1,000,000.00". */
export function formatMoney(minor: string, currency: string): string {
  const value = BigInt(minor);
  const negative = value < 0n;
  const abs = negative ? -value : value;
  const whole = (abs / 100n).toString().replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  const cents = (abs % 100n).toString().padStart(2, "0");
  const symbol = currency in SYMBOL ? SYMBOL[currency as WireCurrency] : `${currency} `;
  return `${negative ? "-" : ""}${symbol}${whole}.${cents}`;
}
