/**
 * Repeating payments (Michael's 15 rules, approved 18 December 2026).
 *
 * This module holds the rules that need no database: what may repeat, the
 * dates a schedule falls on, how a repeating payment moves between states,
 * who must approve it when it is set up, and what happens after a failed
 * attempt. Migration 0042 checks the same terms again when they are written.
 *
 * Dates are Lagos calendar days written "YYYY-MM-DD" (rule 2). A day carries
 * no time, so day arithmetic is done on UTC midnights, where no clock change
 * can shift it.
 */
import { DomainError } from "../errors";
import { instant, lagosParts, type Instant } from "../time/instant";

/** Rule 1: a transfer to a saved payee, or a bill. */
export const REPEATING_RAILS = ["transfer", "bill"] as const;
export type RepeatingRail = (typeof REPEATING_RAILS)[number];

/** Rule 1: a fixed amount, or "up to" an amount for bills that vary. */
export const AMOUNT_KINDS = ["fixed", "up_to"] as const;
export type AmountKind = (typeof AMOUNT_KINDS)[number];

/** Rule 2. */
export const REPEAT_EVERY = ["week", "month", "year"] as const;
export type RepeatEvery = (typeof REPEAT_EVERY)[number];

/** Rule 2: it ends on a date, after a number of payments, or never. */
export const REPEAT_ENDS = ["never", "on_date", "after_count"] as const;
export type RepeatEnds = (typeof REPEAT_ENDS)[number];

export const REPEATING_STATUSES = [
  "awaiting_approval",
  "active",
  "paused",
  "stopped",
  "ended",
  "declined",
] as const;
export type RepeatingStatus = (typeof REPEATING_STATUSES)[number];

/** Why it is paused: a person paused it (rule 11), failures (rule 9), or the payee's bank details changed (rule 10). */
export const PAUSE_REASONS = ["person", "failures", "bank_change"] as const;
export type PauseReason = (typeof PAUSE_REASONS)[number];

/** Rule 13: naira only for now. */
export const REPEATING_CURRENCY = "NGN" as const;
/** The most one payment may be, as elsewhere (10^15 minor units). */
export const REPEATING_MAX_MINOR = 1_000_000_000_000_000n;
/** "After a number of payments": at most this many. */
export const REPEATING_MAX_COUNT = 1000;
/** The name a person gives it, such as "Rent" or "Electricity". */
export const REPEATING_LABEL_MAX = 60;
/** How far ahead the first date may be set. */
export const REPEATING_START_MAX_DAYS = 366;

/** Rule 9: it pauses itself after this many failed dates in a row. */
export const PAUSE_AFTER_FAILURES = 3;
/**
 * Rule 7: a bank or network error is tried twice more within 24 hours,
 * this long after the first attempt and after the second.
 */
export const RETRY_AFTER_MS = [60 * 60 * 1000, 6 * 60 * 60 * 1000] as const;
/** Rule 6: the reminder goes the day before a payment. */
export const REMINDER_DAYS_BEFORE = 1;

export class InvalidRepeatingError extends DomainError {
  readonly code = "invalid_repeating_payment";

  constructor(
    readonly field: string,
    reason: string,
  ) {
    super(`Invalid repeating payment ${field}: ${reason}`);
  }
}

// --- Days -------------------------------------------------------------------

/** A Lagos calendar day, "YYYY-MM-DD". */
export type LocalDay = string;

const DAY = /^(\d{4})-(\d{2})-(\d{2})$/;
const DAY_MS = 86_400_000;

function parts(day: LocalDay): { y: number; m: number; d: number } | null {
  const match = DAY.exec(day);
  if (match === null) return null;
  const y = Number(match[1]);
  const m = Number(match[2]);
  const d = Number(match[3]);
  if (y < 2000 || y > 9999 || m < 1 || m > 12 || d < 1 || d > daysInMonth(y, m)) return null;
  return { y, m, d };
}

function format(y: number, m: number, d: number): LocalDay {
  return `${String(y).padStart(4, "0")}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
}

/** Days in a month, `m` from 1 to 12. */
export function daysInMonth(y: number, m: number): number {
  return new Date(Date.UTC(y, m, 0)).getUTCDate();
}

export function isLocalDay(value: unknown): value is LocalDay {
  return typeof value === "string" && parts(value) !== null;
}

function must(day: LocalDay): { y: number; m: number; d: number } {
  const p = parts(day);
  if (p === null) throw new InvalidRepeatingError("day", `${day} is not a date`);
  return p;
}

/** The Lagos day `at` falls on. */
export function lagosDay(at: Instant): LocalDay {
  const { year, month, day } = lagosParts(at);
  return format(year, month, day);
}

export function addDays(day: LocalDay, n: number): LocalDay {
  const { y, m, d } = must(day);
  const t = new Date(Date.UTC(y, m - 1, d) + n * DAY_MS);
  return format(t.getUTCFullYear(), t.getUTCMonth() + 1, t.getUTCDate());
}

/** Whole days from `a` to `b` (negative if `b` is earlier). */
export function daysBetween(a: LocalDay, b: LocalDay): number {
  const p = must(a);
  const q = must(b);
  // Both are UTC midnights, so the gap is an exact multiple of a day.
  return (Date.UTC(q.y, q.m - 1, q.d) - Date.UTC(p.y, p.m - 1, p.d)) / DAY_MS;
}

/** Whole-number division of two non-negative integers, with no rounding. */
function wholeDiv(a: number, b: number): number {
  return (a - (a % b)) / b;
}

// --- Schedules --------------------------------------------------------------

export interface Schedule {
  readonly every: RepeatEvery;
  /** The first date. Its weekday, or its day of the month, sets the rest. */
  readonly startsOn: LocalDay;
  readonly ends: RepeatEnds;
  /** `on_date` only: the last date a payment may fall on. */
  readonly endsOn: LocalDay | null;
  /** `after_count` only: how many payments in all. */
  readonly endCount: number | null;
}

/**
 * The `n`th date of the schedule, from 0 (the start). Rule 2: a monthly or
 * yearly date past the end of a shorter month falls on its last day. The
 * day is always worked out from the start, so the 31st stays the 31st in
 * the months that have one, rather than drifting to the 28th after February.
 */
export function dueOn(schedule: Pick<Schedule, "every" | "startsOn">, n: number): LocalDay {
  if (!Number.isSafeInteger(n) || n < 0) throw new RangeError("n is a whole number from 0");
  const { y, m, d } = must(schedule.startsOn);
  switch (schedule.every) {
    case "week":
      return addDays(schedule.startsOn, 7 * n);
    case "month": {
      const months = m - 1 + n;
      const year = y + wholeDiv(months, 12);
      const month = (months % 12) + 1;
      return format(year, month, Math.min(d, daysInMonth(year, month)));
    }
    case "year":
      return format(y + n, m, Math.min(d, daysInMonth(y + n, m)));
  }
}

/** The smallest `n` whose date is on or after `day`. */
export function firstIndexOnOrAfter(
  schedule: Pick<Schedule, "every" | "startsOn">,
  day: LocalDay,
): number {
  const gap = daysBetween(schedule.startsOn, day);
  if (gap <= 0) return 0;
  const per = schedule.every === "week" ? 7 : schedule.every === "month" ? 28 : 365;
  // An estimate a little low, then step forward: a month or year is never
  // shorter than `per` days, so this never overshoots.
  let n = Math.max(0, wholeDiv(gap, per + 3) - 1);
  while (dueOn(schedule, n) < day) n += 1;
  return n;
}

/**
 * Whether the `n`th date is inside the schedule's end. `paidBefore` is how
 * many payments have been made before it: "after a number of payments"
 * counts payments made, so a skipped date doesn't use one up.
 */
export function withinEnd(schedule: Schedule, n: number, paidBefore: number): boolean {
  switch (schedule.ends) {
    case "never":
      return true;
    case "on_date":
      return schedule.endsOn !== null && dueOn(schedule, n) <= schedule.endsOn;
    case "after_count":
      return schedule.endCount !== null && paidBefore < schedule.endCount;
  }
}

/**
 * The next date to pay on or after `from`, or null when the schedule has
 * ended. Rules 8 and 11: dates before `from` (missed, failed or paused) are
 * skipped, never caught up, so a payment is never doubled.
 */
export function nextDue(schedule: Schedule, from: LocalDay, paidBefore: number): LocalDay | null {
  const n = firstIndexOnOrAfter(schedule, from);
  return withinEnd(schedule, n, paidBefore) ? dueOn(schedule, n) : null;
}

// --- Terms -----------------------------------------------------------------

/** What is paid, to whom and when. Any change is approved again (rule 3). */
export interface RepeatingTerms extends Schedule {
  readonly rail: RepeatingRail;
  readonly payeeId: string;
  readonly amountKind: AmountKind;
  /** Paid each time, in kobo. */
  readonly amountMinor: bigint;
  /** `up_to` only: the most a single date may be without asking (rule 5). */
  readonly ceilingMinor: bigint | null;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Checks terms a person sets, on the day `today` (Lagos). Throws
 * InvalidRepeatingError. Rules 1, 2 and 13.
 */
export function repeatingTerms(input: RepeatingTerms, today: LocalDay): RepeatingTerms {
  const fail = (field: string, reason: string): never => {
    throw new InvalidRepeatingError(field, reason);
  };
  if (!(REPEATING_RAILS as readonly string[]).includes(input.rail)) {
    fail("rail", "must be transfer or bill");
  }
  if (!UUID.test(input.payeeId)) fail("payeeId", "must be a saved payee's id");
  if (!(AMOUNT_KINDS as readonly string[]).includes(input.amountKind)) {
    fail("amountKind", "must be fixed or up_to");
  }
  if (input.amountKind === "up_to" && input.rail !== "bill") {
    fail("amountKind", "only a bill may vary");
  }
  const amount = input.amountMinor;
  if (amount <= 0n || amount > REPEATING_MAX_MINOR) fail("amountMinor", "must be more than zero");
  if (input.amountKind === "fixed" && input.ceilingMinor !== null) {
    fail("ceilingMinor", "a fixed amount has no ceiling");
  }
  if (input.amountKind === "up_to") {
    const ceiling = input.ceilingMinor;
    if (ceiling === null) fail("ceilingMinor", "an up-to amount needs a ceiling");
    else if (ceiling < amount || ceiling > REPEATING_MAX_MINOR) {
      fail("ceilingMinor", "must be at least the usual amount");
    }
  }
  if (!(REPEAT_EVERY as readonly string[]).includes(input.every)) {
    fail("every", "must be week, month or year");
  }
  if (!isLocalDay(input.startsOn)) fail("startsOn", "must be a date");
  const ahead = daysBetween(today, input.startsOn);
  if (ahead < 0) fail("startsOn", "can't be in the past");
  if (ahead > REPEATING_START_MAX_DAYS) fail("startsOn", "must be within a year");
  switch (input.ends) {
    case "never":
      if (input.endsOn !== null || input.endCount !== null) fail("ends", "never has no end");
      break;
    case "on_date":
      if (input.endCount !== null) fail("endCount", "only for after_count");
      if (input.endsOn === null || !isLocalDay(input.endsOn)) fail("endsOn", "must be a date");
      else if (input.endsOn < input.startsOn) fail("endsOn", "can't be before the first date");
      break;
    case "after_count": {
      if (input.endsOn !== null) fail("endsOn", "only for on_date");
      const count = input.endCount;
      if (count === null || !Number.isSafeInteger(count) || count < 1) {
        fail("endCount", "must be at least 1");
      } else if (count > REPEATING_MAX_COUNT) {
        fail("endCount", `must be at most ${REPEATING_MAX_COUNT}`);
      }
      break;
    }
    default:
      fail("ends", "must be never, on_date or after_count");
  }
  return Object.freeze({ ...input });
}

/** The most one date may cost without asking: the ceiling, or the fixed amount. */
export function mostPerDate(terms: Pick<RepeatingTerms, "amountMinor" | "ceilingMinor">): bigint {
  return terms.ceilingMinor ?? terms.amountMinor;
}

/** Rule 3: whether new terms differ from the approved ones in anything that needs approval. */
export function termsChanged(a: RepeatingTerms, b: RepeatingTerms): boolean {
  return (
    a.rail !== b.rail ||
    a.payeeId !== b.payeeId ||
    a.amountKind !== b.amountKind ||
    a.amountMinor !== b.amountMinor ||
    a.ceilingMinor !== b.ceilingMinor ||
    a.every !== b.every ||
    a.startsOn !== b.startsOn ||
    a.ends !== b.ends ||
    a.endsOn !== b.endsOn ||
    a.endCount !== b.endCount
  );
}

/**
 * Rule 5: what one date pays. A bill's amount for one date may be set
 * lower or higher than usual; above its ceiling, that date waits for a
 * person instead of going.
 */
export function amountForDate(
  terms: Pick<RepeatingTerms, "amountKind" | "amountMinor" | "ceilingMinor">,
  setForDate: bigint | null,
): { readonly amountMinor: bigint; readonly overCeiling: boolean } {
  const amountMinor = setForDate ?? terms.amountMinor;
  return { amountMinor, overCeiling: amountMinor > mostPerDate(terms) };
}

// --- Setup approval (rules 3 and 12) -----------------------------------------

/**
 * Whether new terms need another person's yes before they run. The owner
 * who sets it up approves it alone up to the line where a payment they
 * prepared on the payments desk would need someone else: the desk's
 * naira approval threshold. Above it, the same people and steps approve it
 * as would approve a one-off payment of the most one date can cost
 * (policy/approval: checkAnswer).
 */
export function needsSetupApproval(
  terms: Pick<RepeatingTerms, "amountMinor" | "ceilingMinor">,
  deskThresholdMinor: bigint,
): boolean {
  return mostPerDate(terms) > deskThresholdMinor;
}

// --- States ----------------------------------------------------------------

export const REPEATING_TRANSITIONS: readonly (readonly [RepeatingStatus, RepeatingStatus])[] = [
  ["awaiting_approval", "active"],
  ["awaiting_approval", "declined"],
  // The person who set it up may withdraw it before anyone answers.
  ["awaiting_approval", "stopped"],
  ["active", "paused"],
  ["active", "stopped"],
  ["active", "ended"],
  ["paused", "active"],
  ["paused", "stopped"],
  ["paused", "ended"],
];

export function canMove(from: RepeatingStatus, to: RepeatingStatus): boolean {
  return REPEATING_TRANSITIONS.some(([a, b]) => a === from && b === to);
}

/** Stopped, ended and declined are final. */
export function isFinalRepeating(status: RepeatingStatus): boolean {
  return status === "stopped" || status === "ended" || status === "declined";
}

/**
 * Rule 10: a pause for changed bank details lifts only once a person
 * confirms the new details, not with a plain resume.
 */
export function resumeNeedsConfirmation(reason: PauseReason | null): boolean {
  return reason === "bank_change";
}

// --- Failures (rules 7 and 9) ------------------------------------------------

/** A bank or network error may pass; a refusal (a closed account) won't. */
export type FailureKind = "transient" | "refused";

export type AfterFailure =
  | { readonly kind: "retry"; readonly at: Instant }
  | { readonly kind: "give_up" };

/**
 * After attempt `attempt` (1, 2 or 3) of a date fails. The first attempt's
 * time anchors the retries, so all three fall within 24 hours.
 */
export function afterFailure(
  failure: FailureKind,
  attempt: number,
  firstAttemptAt: Instant,
): AfterFailure {
  if (failure === "refused") return { kind: "give_up" };
  const delay = RETRY_AFTER_MS[attempt - 1];
  if (delay === undefined) return { kind: "give_up" };
  return { kind: "retry", at: instant(firstAttemptAt + delay) };
}

/** Rule 9: the failed dates in a row after one date ends, and whether to pause. */
export function failuresAfterDate(
  inRow: number,
  paid: boolean,
): { readonly inRow: number; readonly pause: boolean } {
  if (paid) return { inRow: 0, pause: false };
  const next = inRow + 1;
  return { inRow: next, pause: next >= PAUSE_AFTER_FAILURES };
}
