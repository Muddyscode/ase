/**
 * Plain words for the admin console's numbers. Claude spend arrives in
 * micro-dollars (millionths of a US dollar) and is an estimate (ADR 0015, B1).
 */

const MICRO_PER_CENT = 10_000;

/** "$0.00", "under $0.01", "$3.27", "$10,000.00". Rounds to the nearest cent. */
export function usdFromMicro(micro: number): string {
  if (!Number.isFinite(micro) || micro <= 0) return "$0.00";
  if (micro < MICRO_PER_CENT / 2) return "under $0.01";
  const cents = Math.round(micro / MICRO_PER_CENT);
  const dollars = Math.floor(cents / 100);
  return `$${dollars.toLocaleString("en-US")}.${String(cents % 100).padStart(2, "0")}`;
}

/** "10" or "10.5" or "$10.50" to micro-dollars; null if it is not a plain amount. */
export function microFromUsd(text: string): number | null {
  const m = /^\$?\s*(\d{1,5})(?:\.(\d{1,2}))?$/.exec(text.trim().replace(/,/g, ""));
  if (m === null) return null;
  const cents = Number(m[1]) * 100 + Number((m[2] ?? "").padEnd(2, "0"));
  return cents * MICRO_PER_CENT;
}

/** The limit as typed into its field: "10" for $10, "12.5" for $12.50. */
export function usdInput(micro: number): string {
  const cents = Math.round(micro / MICRO_PER_CENT);
  return cents % 100 === 0
    ? String(cents / 100)
    : `${Math.floor(cents / 100)}.${String(cents % 100).padStart(2, "0")}`;
}

/** How much of the limit is used, 0 to 100, for the bar. */
export function percentUsed(spent: number, limit: number): number {
  if (limit <= 0) return spent > 0 ? 100 : 0;
  return Math.min(100, Math.max(0, Math.round((spent / limit) * 100)));
}

/** 1234567 to "1.2M", 52300 to "52.3k", 812 to "812". */
export function compact(n: number): string {
  if (n >= 1_000_000) return `${trim(n / 1_000_000)}M`;
  if (n >= 1_000) return `${trim(n / 1_000)}k`;
  return String(n);
}

function trim(x: number): string {
  return x.toFixed(1).replace(/\.0$/, "");
}
