import type { v1 } from "@ase/contracts";
import { formatMinor } from "../../_lib/money";

/**
 * Runway's words and the typed figure's reading. Pure, so it is tested
 * without a browser. Money stays in bigint minor units until it becomes text.
 */

export type BalanceCurrency = v1.TypeBalanceRequest["currency"];

/** The most the API takes: ten trillion, in minor units. */
const MAX_MINOR = 1_000_000_000_000_000n;

/**
 * What a person typed, as minor units: "1,500,000", "₦1 500 000.50" and
 * "1500000.5" all read; anything else, more than two decimals or a minus
 * sign, is null so the form can say so.
 */
export function readMajor(typed: string): bigint | null {
  const plain = typed.replace(/[\s,₦$]/g, "");
  const m = /^(\d{1,13})(?:\.(\d{0,2}))?$/.exec(plain);
  if (m === null) return null;
  const minor = BigInt(m[1] ?? "0") * 100n + BigInt((m[2] ?? "").padEnd(2, "0"));
  return minor > MAX_MINOR ? null : minor;
}

/** "4.2 months", "1 month", "less than a month"; null when nothing was paid. */
export function monthsWords(months: number | null): string | null {
  if (months === null) return null;
  if (months < 1) return "less than a month";
  return months === 1 ? "1 month" : `${months} months`;
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/** "18 Dec", in Lagos time, from an ISO time. */
export function dayWords(iso: string): string {
  const lagos = new Date(Date.parse(iso) + 60 * 60 * 1000);
  return `${lagos.getUTCDate()} ${MONTHS[lagos.getUTCMonth()] ?? ""}`;
}

/** "Typed by Ada on 18 Dec", or "by you" for the person reading. */
export function typedWords(item: v1.BalanceItem, me: string): string {
  const who =
    item.typedBy.userId === me ? "you" : (item.typedBy.name ?? "someone in your workspace");
  return `Typed by ${who} on ${dayWords(item.typedAt)}`;
}

/** "About ₦75,000.00 a month, over the last 90 days." */
export function paceWords(item: v1.BalanceItem): string {
  const r = item.runway;
  const over = r.basisDays === 1 ? "today" : `over the last ${r.basisDays} days`;
  if (r.months === null)
    return `Nothing was paid in ${item.balance.currency === "NGN" ? "naira" : "dollars"} ${over}, so there is no pace to measure yet.`;
  return `About ${formatMinor(BigInt(r.monthly.minor), r.monthly.currency)} a month, paid ${over}.`;
}

/** How full the runway gauge is drawn: a year fills it. 0 to 1. */
export function gaugeShare(months: number | null): number {
  if (months === null) return 0;
  return Math.max(0, Math.min(1, months / 12));
}
