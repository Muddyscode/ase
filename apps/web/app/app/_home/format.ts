import type { v1 } from "@ase/contracts";
import { formatMinor } from "../../_lib/money";

/**
 * The homes' arithmetic and words. Pure, so it is tested without a browser.
 * Money stays in bigint minor units until the last step, where it becomes text.
 */

type Summary = v1.PaymentsSummaryResponse;
type StageLine = Summary["now"]["waiting"][number];
type PaidLine = Summary["paid"][number];

/** How many payments a stage holds, across currencies. */
export function count(lines: readonly StageLine[]): number {
  return lines.reduce((n, l) => n + l.count, 0);
}

/**
 * What was paid, in naira: naira payments as they are, dollar payments at
 * their locked price. `complete` is false when a dollar payment had no
 * locked price, so the figure is short and the page says so.
 */
export function paidInNaira(lines: readonly PaidLine[]): { minor: bigint; complete: boolean } {
  let minor = 0n;
  let complete = true;
  for (const l of lines) {
    if (l.currency === "NGN") minor += BigInt(l.total.minor);
    else if (l.nairaValue === null) complete = false;
    else minor += BigInt(l.nairaValue.minor);
  }
  return { minor, complete };
}

/** "₦12,000.00 and $150.00"; "nothing" for no lines. Naira first, as the API sends them. */
export function totals(lines: readonly StageLine[]): string {
  if (lines.length === 0) return "nothing";
  return lines.map((l) => formatMinor(BigInt(l.total.minor), l.total.currency)).join(" and ");
}

/** "1 payment", "3 payments". */
export function payments(n: number): string {
  return `${n} ${n === 1 ? "payment" : "payments"}`;
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/** "2026-12-01".."2026-12-31" -> "1 to 31 Dec"; across months "29 Dec to 4 Jan". */
export function windowWords(from: string, to: string): string {
  const [, fm, fd] = from.split("-").map(Number);
  const [, tm, td] = to.split("-").map(Number);
  const month = (m: number | undefined) => MONTHS[(m ?? 1) - 1] ?? "";
  return fm === tm ? `${fd} to ${td} ${month(tm)}` : `${fd} ${month(fm)} to ${td} ${month(tm)}`;
}

/** "3h 20m left", "45m left", "expiring now", from an expiry time. */
export function leftUntil(expiresAtIso: string, nowMs: number): string {
  const left = Date.parse(expiresAtIso) - nowMs;
  if (!(left > 0)) return "expiring now";
  const hours = Math.floor(left / 3_600_000);
  const minutes = Math.floor((left % 3_600_000) / 60_000);
  return hours > 0 ? `${hours}h ${minutes}m left` : `${minutes}m left`;
}

/**
 * The stage bar: each stage's share of everything in play, as whole percents
 * that add up to 100 when anything is in play. Tiny shares still show a sliver.
 */
export function shares(parts: readonly number[]): number[] {
  const all = parts.reduce((a, b) => a + b, 0);
  if (all === 0) return parts.map(() => 0);
  const raw = parts.map((p) => (p === 0 ? 0 : Math.max(4, (p / all) * 100)));
  const scale = 100 / raw.reduce((a, b) => a + b, 0);
  const out = raw.map((r) => Math.round(r * scale));
  const drift = 100 - out.reduce((a, b) => a + b, 0);
  const biggest = out.indexOf(Math.max(...out));
  out[biggest] = (out[biggest] ?? 0) + drift;
  return out;
}

/** Status in a word or two, for a row. Same words as the inbox. */
export type Stage = "paid" | "waiting" | "moving" | "attention" | "stopped";

const STAGE_OF: Record<string, Stage> = {
  settled: "paid",
  awaiting_approval: "waiting",
  needs_attention: "attention",
  submitted: "moving",
  evaluating: "moving",
  approved: "moving",
  funding: "moving",
  card_issued: "moving",
  sending: "moving",
  confirming: "moving",
  blocked: "stopped",
  rejected: "stopped",
  expired: "stopped",
  failed: "stopped",
  voided: "stopped",
};

export function stageOf(status: string): Stage {
  return STAGE_OF[status] ?? "moving";
}
