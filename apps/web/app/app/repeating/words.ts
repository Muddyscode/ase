import type { v1 } from "@ase/contracts";
import { formatAmount } from "../../_lib/wire";

/**
 * Repeating payments in plain words (the 15 rules approved 18 December).
 * Pure functions, so the list, the home and the tests read the same.
 */

const MONTHS = [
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
] as const;

/** "2026-12-31" -> "31 Dec 2026". A calendar day in Lagos, so no clock and no zone. */
export function dayWords(isoDay: string): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(isoDay);
  if (m === null) return isoDay;
  const month = MONTHS[Number(m[2]) - 1];
  if (month === undefined) return isoDay;
  return `${Number(m[3])} ${month} ${m[1]}`;
}

function ordinal(n: number): string {
  const tens = n % 100;
  if (tens >= 11 && tens <= 13) return `${n}th`;
  switch (n % 10) {
    case 1:
      return `${n}st`;
    case 2:
      return `${n}nd`;
    case 3:
      return `${n}rd`;
    default:
      return `${n}th`;
  }
}

const WEEKDAYS = [
  "Sunday",
  "Monday",
  "Tuesday",
  "Wednesday",
  "Thursday",
  "Friday",
  "Saturday",
] as const;

/**
 * "Every month on the 31st (the last day in shorter months)" (rule 2). The
 * weekday comes from the start date's calendar, which is the same in every zone.
 */
export function scheduleWords(terms: Pick<v1.RepeatingTermsWire, "every" | "startsOn">): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(terms.startsOn);
  if (m === null) return `Every ${terms.every}`;
  const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
  switch (terms.every) {
    case "week": {
      const weekday = WEEKDAYS[new Date(Date.UTC(y, mo - 1, d)).getUTCDay()];
      return `Every ${weekday ?? "week"}`;
    }
    case "month":
      return d >= 29
        ? `Every month on the ${ordinal(d)}, or the last day of a shorter month`
        : `Every month on the ${ordinal(d)}`;
    case "year": {
      const month = MONTHS[mo - 1] ?? "";
      return mo === 2 && d === 29
        ? "Every year on 29 Feb, or 28 Feb when there is none"
        : `Every year on ${d} ${month}`;
    }
  }
}

/** How it ends (rule 2). */
export function endsWords(ends: v1.RepeatEndsWire): string {
  switch (ends.kind) {
    case "never":
      return "Until it is stopped";
    case "on_date":
      return `Until ${dayWords(ends.on)}`;
    case "after_count":
      return ends.count === 1 ? "Once" : `${ends.count} payments`;
  }
}

/** "₦25,000" or "Usually ₦18,000, up to ₦25,000" for a bill that varies (rules 1 and 5). */
export function amountWords(terms: Pick<v1.RepeatingTermsWire, "amount" | "upTo">): string {
  const usual = formatAmount(terms.amount);
  return terms.upTo === null ? usual : `Usually ${usual}, up to ${formatAmount(terms.upTo)}`;
}

export type Tone = "paid" | "wait" | "blocked";

/** Where one stands, in a few words, and the colour of its chip. */
export function standing(item: v1.RepeatingItem): {
  readonly words: string;
  readonly tone: Tone;
  readonly detail: string;
} {
  switch (item.status) {
    case "awaiting_approval":
      return {
        words: "Waiting for approval",
        tone: "wait",
        detail: "Nothing is paid until it is approved once (rule 3).",
      };
    case "active":
      if (item.pending !== null) {
        return {
          words: "Change waiting",
          tone: "wait",
          detail: "The old terms keep running until the change is approved.",
        };
      }
      if (item.limitCheck !== null && !limitPassed(item.limitCheck)) {
        return item.limitCheck.state === "held"
          ? {
              words: "Waiting for an owner",
              tone: "blocked",
              detail: `${limitListWords(item.limitCheck.limits)} stops the ${dayWords(item.limitCheck.dueOn)} payment. It waits for an owner, then is declined.`,
            }
          : {
              words: "A limit may stop it",
              tone: "wait",
              detail: `${limitListWords(item.limitCheck.limits)} would stop the ${dayWords(item.limitCheck.dueOn)} payment.`,
            };
      }
      return item.next === null
        ? { words: "Running", tone: "paid", detail: "No date is due yet." }
        : item.next.overCeiling
          ? {
              words: "Next date waits",
              tone: "wait",
              detail:
                "The next amount is above what was approved, so nothing is paid until an owner allows that one payment.",
            }
          : {
              words: "Running",
              tone: "paid",
              detail: `Next payment ${dayWords(item.next.dueOn)}.`,
            };
    case "paused":
      return pausedStanding(item.pauseReason);
    case "stopped":
      return { words: "Stopped", tone: "blocked", detail: "It won't pay again." };
    case "ended":
      return { words: "Finished", tone: "paid", detail: "Every date it was set for has passed." };
    case "declined":
      return { words: "Declined", tone: "blocked", detail: "It was never approved." };
  }
}

/** Why a paused one is paused: by a person, after 3 failures, or for new bank details. */
function pausedStanding(reason: v1.RepeatingItem["pauseReason"]): {
  readonly words: string;
  readonly tone: Tone;
  readonly detail: string;
} {
  switch (reason) {
    case "failures":
      return {
        words: "Paused after 3 failures",
        tone: "blocked",
        detail: "Three dates in a row failed, so it stopped trying until someone resumes it.",
      };
    case "bank_change":
      return {
        words: "Paused for new bank details",
        tone: "blocked",
        detail: "The payee's bank details changed. Confirm the new details to resume.",
      };
    case "person":
    case null:
      return {
        words: "Paused",
        tone: "wait",
        detail: "Dates while it is paused are skipped, not paid later.",
      };
  }
}

/** Whether this one is still part of the money's future: the home lists only these. */
export function isLive(item: v1.RepeatingItem): boolean {
  return (
    item.status === "active" || item.status === "paused" || item.status === "awaiting_approval"
  );
}

/** Soonest next date first; then waiting, then paused; ended ones last. */
export function byNext(a: v1.RepeatingItem, b: v1.RepeatingItem): number {
  const rank = (i: v1.RepeatingItem) =>
    i.status === "awaiting_approval" || i.pending !== null
      ? 0
      : i.status === "active"
        ? 1
        : i.status === "paused"
          ? 2
          : 3;
  const r = rank(a) - rank(b);
  if (r !== 0) return r;
  const an = a.next?.dueOn ?? "9999-12-31";
  const bn = b.next?.dueOn ?? "9999-12-31";
  return an < bn ? -1 : an > bn ? 1 : a.name.localeCompare(b.name);
}

/** The terms people read on a card: what runs now, or what waits if nothing runs yet. */
export function shownTerms(item: v1.RepeatingItem): v1.RepeatingTermsWire | null {
  return item.current ?? item.pending;
}

type Role = v1.Membership["role"];

/**
 * Whether this person can answer the terms that wait: the owner or an
 * approver, not the one who set them up, and not twice (rules 3 and 12). The
 * API checks again, with the amount and the second-answer step.
 */
export function canAnswer(item: v1.RepeatingItem, userId: string, role: Role): boolean {
  const waiting = item.pending;
  if (waiting === null || waiting.state !== "awaiting_approval") return false;
  if (role !== "owner" && role !== "approver") return false;
  if (waiting.proposedBy === userId) return false;
  return !waiting.answers.some((a) => a.userId === userId);
}

/** Pause, resume and stop: the owner or an approver, while it can still pay (rule 11). */
export function canControl(item: v1.RepeatingItem, role: Role): boolean {
  if (role !== "owner" && role !== "approver") return false;
  return item.status === "active" || item.status === "paused";
}

/** Today's date in Lagos, which keeps UTC+1 all year: the soonest a first payment can be. */
export function lagosToday(nowMs: number): string {
  return new Date(nowMs + 3_600_000).toISOString().slice(0, 10);
}

type LimitCheck = NonNullable<v1.RepeatingItem["limitCheck"]>;

/** Each hard limit an owner can pass for one date, as people say it (unit 61). */
export const LIMIT_WORDS: Record<v1.PassableLimitName, string> = {
  single_payment_cap: "the most for one payment",
  period_budget: "the budget",
  velocity: "the number of payments an hour",
  time_window: "the hours payments may go out",
  approval_threshold: "the amount you approved",
};

/** "The budget", "The budget and the most for one payment", and so on. */
export function limitListWords(limits: readonly v1.PassableLimitName[]): string {
  const words = limits.map((l) => LIMIT_WORDS[l]);
  if (words.length === 0) return "A limit";
  const joined =
    words.length === 1
      ? words[0]!
      : `${words.slice(0, -1).join(", ")} and ${words[words.length - 1]!}`;
  return joined.charAt(0).toUpperCase() + joined.slice(1);
}

/** Whether an owner already said yes past every limit that stops this date. */
export function limitPassed(check: LimitCheck): boolean {
  return check.limits.length > 0 && check.limits.every((l) => check.passed.includes(l));
}

/**
 * Whether this person can pass the limits on its next date: owners only, on
 * a running one, once per date and amount. A payee that isn't allowed, a payee
 * still in its waiting period and a paused agent can't be passed; those never
 * show here.
 */
export function canPassLimit(item: v1.RepeatingItem, role: Role): boolean {
  if (role !== "owner" || item.status !== "active") return false;
  return item.limitCheck !== null && !limitPassed(item.limitCheck);
}

/** When a held date is declined, as a short time in Lagos. */
export function declineWords(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString("en-GB", {
    timeZone: "Africa/Lagos",
    weekday: "short",
    day: "numeric",
    month: "short",
    hour: "numeric",
    minute: "2-digit",
  });
}
