/**
 * Amounts as people type them, to minor units as the API takes them, and
 * back. Strings and bigint only: never a float, so 0.1 + 0.2 never shows up
 * in a rule that decides when money moves.
 */

/** "1,000" -> "100000"; "₦250,000.5" -> "25000050"; "0" -> "0". Null when it isn't an amount. */
export function typedToMinor(typed: string): string | null {
  const t = typed.replace(/[\s,₦$]/g, "");
  const m = /^([0-9]{1,16})(?:\.([0-9]{1,2}))?$/.exec(t);
  if (m === null) return null;
  const whole = BigInt(m[1]!);
  const cents = BigInt((m[2] ?? "").padEnd(2, "0"));
  return (whole * 100n + cents).toString();
}

/** "100000" -> "1,000"; "25000050" -> "250,000.50". Empty for anything that isn't minor units. */
export function minorToTyped(minor: string): string {
  if (!/^[0-9]{1,18}$/.test(minor)) return "";
  const v = BigInt(minor);
  const whole = (v / 100n).toString().replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  const cents = v % 100n;
  return cents === 0n ? whole : `${whole}.${cents.toString().padStart(2, "0")}`;
}

export const PERIOD_WORDS = {
  day: { each: "each day", noun: "Day" },
  week: { each: "each week", noun: "Week" },
  month: { each: "each month", noun: "Month" },
} as const;

export type Period = keyof typeof PERIOD_WORDS;

export function isPeriod(v: string): v is Period {
  return v === "day" || v === "week" || v === "month";
}

/** Time zones offered for the night window. The workspace's own is added when it isn't here. */
export const ZONES = [
  "Africa/Lagos",
  "Africa/Accra",
  "Africa/Nairobi",
  "Africa/Johannesburg",
  "Africa/Cairo",
  "Europe/London",
  "America/New_York",
  "UTC",
] as const;

export function zonesWith(current: string): readonly string[] {
  return (ZONES as readonly string[]).includes(current) ? ZONES : [current, ...ZONES];
}

/** 24 -> "24 hours"; 48 -> "2 days"; 30 -> "30 hours". */
export function holdWords(hours: number): string {
  if (hours % 24 === 0 && hours > 24) return `${hours / 24} days`;
  return hours === 1 ? "1 hour" : `${hours} hours`;
}
