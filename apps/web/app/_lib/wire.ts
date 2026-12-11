import type { WireAmount } from "@ase/contracts";
import { formatMinor } from "./money";

/** "15000" USD -> "$150.00". The wire carries minor units as a string, never a float. */
export function formatAmount(a: WireAmount): string {
  return formatMinor(BigInt(a.minor), a.currency);
}

const STATUS_WORDS: Record<string, string> = {
  submitted: "Submitted",
  evaluating: "Checking",
  blocked: "Blocked",
  awaiting_approval: "Waiting for you",
  approved: "Approved",
  rejected: "Rejected",
  expired: "Expired",
  funding: "Funding",
  card_issued: "Card issued",
  sending: "Sending",
  confirming: "Confirming",
  needs_attention: "Needs attention",
  settled: "Paid",
  failed: "Failed",
  voided: "Voided",
};

export function statusWords(status: string): string {
  return STATUS_WORDS[status] ?? status;
}

/** "2026-12-11T09:30:00.000Z" -> "11 Dec, 09:30 UTC". Fixed zone, so server and client agree. */
export function formatWhen(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  const month = [
    "Jan",
    "Feb",
    "Mar",
    "Apr",
    "May",
    "Jun",
    "Jul",
    "Aug",
    "Sep",
    "Oct",
    "Nov",
    "Dec",
  ][d.getUTCMonth()];
  const hh = String(d.getUTCHours()).padStart(2, "0");
  const mm = String(d.getUTCMinutes()).padStart(2, "0");
  return `${d.getUTCDate()} ${month ?? ""}, ${hh}:${mm} UTC`;
}

/** Time left before a held intent expires (24 hours from creation, ADR 0013 Q4). */
export function timeLeft(createdAtIso: string, nowMs: number): string {
  const end = new Date(createdAtIso).getTime() + 24 * 60 * 60 * 1000;
  const left = end - nowMs;
  if (!(left > 0)) return "expiring now";
  const hours = Math.floor(left / 3_600_000);
  const minutes = Math.floor((left % 3_600_000) / 60_000);
  return hours > 0 ? `${hours}h ${minutes}m left` : `${minutes}m left`;
}
