/**
 * Plain words for the console's numbers and times. Money arrives as a
 * string of minor units (cents for Claude spend), so it is read as bigint.
 */

/** "$0.00", "$3.27", "$10,000.00" from a cents string. */
export function usd(minor: string): string {
  const cents = /^\d+$/.test(minor) ? BigInt(minor) : 0n;
  const dollars = cents / 100n;
  const rest = (cents % 100n).toString().padStart(2, "0");
  return `$${dollars.toLocaleString("en-US")}.${rest}`;
}

/** "10" or "10.5" or "$10.50" to cents; null if it is not a plain amount up to $10,000. */
export function centsFromUsd(text: string): bigint | null {
  const m = /^\$?\s*(\d{1,5})(?:\.(\d{1,2}))?$/.exec(text.trim().replace(/,/g, ""));
  if (m === null) return null;
  const cents = BigInt(m[1] as string) * 100n + BigInt((m[2] ?? "").padEnd(2, "0"));
  return cents > 1_000_000n ? null : cents;
}

/** The amount as typed back into its field: "10" for $10, "12.50" for $12.50. */
export function usdInput(minor: string): string {
  const cents = /^\d+$/.test(minor) ? BigInt(minor) : 0n;
  return cents % 100n === 0n
    ? (cents / 100n).toString()
    : `${cents / 100n}.${(cents % 100n).toString().padStart(2, "0")}`;
}

/** How much of the limit is used, 0 to 100, for the bar. */
export function percentUsed(spent: string, limit: string): number {
  const s = /^\d+$/.test(spent) ? BigInt(spent) : 0n;
  const l = /^\d+$/.test(limit) ? BigInt(limit) : 0n;
  if (l === 0n) return s > 0n ? 100 : 0;
  const p = Number((s * 100n) / l);
  return Math.min(100, Math.max(0, p));
}

/** 1234567 to "1.2M", 52300 to "52.3k", 812 to "812". */
export function compact(n: number): string {
  if (n >= 1_000_000) return `${trim(n / 1_000_000)}M`;
  if (n >= 1_000) return `${trim(n / 1_000)}k`;
  return String(n);
}

const trim = (x: number) => x.toFixed(1).replace(/\.0$/, "");

/** "18 Dec 2026, 14:05" in Lagos time, where the team works. */
export function when(iso: string | null): string {
  if (iso === null) return "never";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "unknown";
  return new Intl.DateTimeFormat("en-GB", {
    day: "numeric",
    month: "short",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    timeZone: "Africa/Lagos",
  }).format(d);
}

/** "₦0", "₦50", "₦15,000", "₦50.50" from a kobo string. */
export function ngn(minor: string): string {
  const kobo = /^\d+$/.test(minor) ? BigInt(minor) : 0n;
  const rest = kobo % 100n;
  const whole = `₦${(kobo / 100n).toLocaleString("en-US")}`;
  return rest === 0n ? whole : `${whole}.${rest.toString().padStart(2, "0")}`;
}

/** The amount as typed back into its field: "15000" or "50.50". */
export function ngnInput(minor: string): string {
  return ngn(minor).replace(/^₦/, "").replace(/,/g, "");
}

/** Naira prices up to ₦10,000,000: a typo past that is refused, not saved. */
export const MAX_PRICE_KOBO = 1_000_000_000n;

/** "15,000", "₦50" or "50.5" to kobo; null if it is not a plain amount up to the cap. */
export function koboFromNaira(text: string): bigint | null {
  const m = /^₦?\s*(\d{1,8})(?:\.(\d{1,2}))?$/.exec(text.trim().replace(/,/g, ""));
  if (m === null) return null;
  const kobo = BigInt(m[1] as string) * 100n + BigInt((m[2] ?? "").padEnd(2, "0"));
  return kobo > MAX_PRICE_KOBO ? null : kobo;
}

/** What a plan costs in a month with this many paid payments, in kobo. */
export function monthCost(monthlyMinor: string, feeMinor: string, paid: number): string {
  const m = /^\d+$/.test(monthlyMinor) ? BigInt(monthlyMinor) : 0n;
  const f = /^\d+$/.test(feeMinor) ? BigInt(feeMinor) : 0n;
  return (m + f * BigInt(Math.max(0, Math.trunc(paid)))).toString();
}

/** An amount in its own currency: "₦3,500" or "$50.00". */
export function money(minor: string, currency: "NGN" | "USD"): string {
  return currency === "NGN" ? ngn(minor) : usd(minor);
}

/** A bank account as the list shows it: "•••• 4821", never more. */
export function lastFour(last4: string | null): string {
  return last4 === null || !/^\d{4}$/.test(last4) ? "" : `•••• ${last4}`;
}
