/**
 * Running repeating payments (unit 47): what the runner does next for one
 * repeating payment, as pure rules over what it read.
 *
 * Each date is paid on its own Lagos day, from PAY_HOUR, as an ordinary
 * payment on the payments desk. Three days before, the date is planned and
 * checked against the limits (unit 61, rule 1); the reminder goes the day
 * before at the same hour (rule 6). A date that passes with no attempt (the
 * runner was down, or the payment was paused) is skipped, never caught up
 * (rule 8).
 *
 * A date a passable limit stops waits for an owner (unit 61): it is held,
 * looked at again every few hours, and declined after 72 hours.
 */
import { instant, lagosMidnight, type Instant } from "../time/instant";
import {
  addDays,
  afterFailure,
  failuresAfterDate,
  lagosDay,
  nextDue,
  REMINDER_DAYS_BEFORE,
  type FailureKind,
  type LocalDay,
  type Schedule,
} from "./repeating";

/** Dates are paid from 09:00 Lagos time, and reminded the day before then. */
export const PAY_HOUR = 9;
/** While a date's payment is out, look again at least this often. */
export const PENDING_RECHECK_MS = 60 * 60 * 1000;
/** A date is planned and checked against the limits this many days before (unit 61, rule 1). */
export const PRECHECK_DAYS_BEFORE = 3;
/** A held date is looked at again, and owners reminded, this often (unit 61, rule 3). */
export const HELD_REMIND_MS = 4 * 60 * 60 * 1000;
/** A held date nobody answered is declined after this long (unit 61, rule 6). */
export const HELD_FOR_MS = 72 * 60 * 60 * 1000;

const HOUR_MS = 3_600_000;

/** The moment it is `hour`:00 in Lagos on `day`. */
export function lagosTime(day: LocalDay, hour: number): Instant {
  const [y, m, d] = day.split("-").map(Number) as [number, number, number];
  return instant(lagosMidnight(y, m, d) + hour * HOUR_MS);
}

export const RUN_STATES = [
  "upcoming",
  /** A limit stopped it on its day: waiting for an owner (unit 61). */
  "held",
  "paying",
  "retry_wait",
  "paid",
  "failed",
  "declined",
  "skipped",
] as const;
export type RunState = (typeof RUN_STATES)[number];

export function isFinalRun(state: RunState): boolean {
  return state === "paid" || state === "failed" || state === "declined" || state === "skipped";
}

/** What to do when no date is open. */
export type RunStep =
  /** The schedule is over (rule 2). */
  | { readonly kind: "end" }
  /** Nothing to do until `at`. */
  | { readonly kind: "wait"; readonly at: Instant }
  /** Write `due`'s row and check it against the limits (unit 61, rule 1). */
  | { readonly kind: "plan"; readonly due: LocalDay };

/**
 * The next step with no date open. `lastDue` is the latest date that has a
 * row already (any state), so a date is never taken twice.
 */
export function nextRunStep(
  schedule: Schedule,
  paidCount: number,
  lastDue: LocalDay | null,
  now: Instant,
): RunStep {
  const today = lagosDay(now);
  const afterLast = lastDue === null ? today : addDays(lastDue, 1);
  const from = afterLast > today ? afterLast : today;
  const due = nextDue(schedule, from, paidCount);
  if (due === null) return { kind: "end" };
  const planAt = lagosTime(addDays(due, -PRECHECK_DAYS_BEFORE), PAY_HOUR);
  return now >= planAt ? { kind: "plan", due } : { kind: "wait", at: planAt };
}

/**
 * A planned date: remind the day before (rule 6), pay it on its day, skip it
 * once its day has passed. A date planned late is reminded only if there is
 * still time before it pays.
 */
export function upcomingStep(
  due: LocalDay,
  now: Instant,
  reminded: boolean,
):
  | { readonly kind: "pay" }
  | { readonly kind: "remind" }
  | { readonly kind: "wait"; readonly at: Instant }
  | { readonly kind: "skip" } {
  const today = lagosDay(now);
  if (due < today) return { kind: "skip" };
  const payAt = lagosTime(due, PAY_HOUR);
  if (now >= payAt) return { kind: "pay" };
  const remindAt = lagosTime(addDays(due, -REMINDER_DAYS_BEFORE), PAY_HOUR);
  if (reminded) return { kind: "wait", at: payAt };
  return now >= remindAt ? { kind: "remind" } : { kind: "wait", at: remindAt };
}

/**
 * A held date (unit 61, rules 3, 5 and 6): decline it after 72 hours, look
 * again (and remind owners) every 4 hours, else wait.
 */
export function heldStep(
  heldSince: Instant,
  lastNoticeAt: Instant,
  now: Instant,
):
  | { readonly kind: "decline" }
  | { readonly kind: "recheck" }
  | { readonly kind: "wait"; readonly at: Instant } {
  const endsAt = heldSince + HELD_FOR_MS;
  if (now >= endsAt) return { kind: "decline" };
  const nextNotice = lastNoticeAt + HELD_REMIND_MS;
  if (now >= nextNotice) return { kind: "recheck" };
  return { kind: "wait", at: instant(Math.min(nextNotice, endsAt)) };
}

/**
 * Failure codes that a second try won't change: the payee is gone, the bank
 * refused (a closed account), the owner who set it up no longer is one, or a
 * hard limit stopped it. Anything else is a bank or network error.
 */
export const REFUSED_FAILURES: readonly string[] = [
  "payee_missing",
  "payout_refused",
  "owner_gone",
  "blocked",
];

/** What one attempt's payment came to. */
export type AttemptOutcome =
  /** Still on its way, or waiting for a person: look again later. */
  | { readonly kind: "pending" }
  | { readonly kind: "paid" }
  /** A person said no, or the approval ran out: the date is not a failure. */
  | { readonly kind: "declined" }
  | { readonly kind: "failed"; readonly failure: FailureKind; readonly code: string };

export function attemptOutcome(status: string, failureCode: string | null): AttemptOutcome {
  switch (status) {
    case "settled":
      return { kind: "paid" };
    case "rejected":
    case "expired":
    case "voided":
      return { kind: "declined" };
    case "blocked":
      return { kind: "failed", failure: "refused", code: "blocked" };
    case "failed": {
      const code = failureCode ?? "failed";
      return {
        kind: "failed",
        failure: REFUSED_FAILURES.includes(code) ? "refused" : "transient",
        code,
      };
    }
    // Money may have left on needs_attention: a person sorts it out, never a retry.
    default:
      return { kind: "pending" };
  }
}

/** After an attempt fails: try again at a time, or end the date (rules 7 and 9). */
export type AfterAttempt =
  | { readonly kind: "retry"; readonly at: Instant }
  | {
      readonly kind: "give_up";
      readonly failuresInRow: number;
      /** Rule 9: three dates in a row failed, so it pauses. */
      readonly pause: boolean;
    };

export function afterAttempt(
  failure: FailureKind,
  attempt: number,
  firstAttemptAt: Instant,
  failuresInRow: number,
): AfterAttempt {
  const next = afterFailure(failure, attempt, firstAttemptAt);
  if (next.kind === "retry") return next;
  const counted = failuresAfterDate(failuresInRow, false);
  return { kind: "give_up", failuresInRow: counted.inRow, pause: counted.pause };
}

/** The idempotency key of one attempt: replaying it never makes a second payment. */
export function attemptKey(repeatingId: string, due: LocalDay, attempt: number): string {
  return `repeating:${repeatingId}:${due}:${attempt}`;
}
