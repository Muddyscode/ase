/**
 * Running repeating payments (unit 47): what the runner does next for one
 * repeating payment, as pure rules over what it read.
 *
 * Each date is paid on its own Lagos day, from PAY_HOUR, as an ordinary
 * payment on the payments desk. The reminder goes the day before at the
 * same hour (rule 6). A date that passes with no attempt (the runner was
 * down, or the payment was paused) is skipped, never caught up (rule 8).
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

const HOUR_MS = 3_600_000;

/** The moment it is `hour`:00 in Lagos on `day`. */
export function lagosTime(day: LocalDay, hour: number): Instant {
  const [y, m, d] = day.split("-").map(Number) as [number, number, number];
  return instant(lagosMidnight(y, m, d) + hour * HOUR_MS);
}

export const RUN_STATES = [
  "upcoming",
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
  /** Send the reminder for `due`, then wait for it (rule 6). */
  | { readonly kind: "remind"; readonly due: LocalDay; readonly payAt: Instant }
  /** Pay `due` now. */
  | { readonly kind: "pay"; readonly due: LocalDay };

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
  const payAt = lagosTime(due, PAY_HOUR);
  if (due === today) return now >= payAt ? { kind: "pay", due } : { kind: "wait", at: payAt };
  const remindAt = lagosTime(addDays(due, -REMINDER_DAYS_BEFORE), PAY_HOUR);
  return now >= remindAt ? { kind: "remind", due, payAt } : { kind: "wait", at: remindAt };
}

/** An upcoming date: pay it on its day, skip it once its day has passed. */
export function upcomingStep(
  due: LocalDay,
  now: Instant,
):
  | { readonly kind: "pay" }
  | { readonly kind: "wait"; readonly at: Instant }
  | { readonly kind: "skip" } {
  const today = lagosDay(now);
  if (due < today) return { kind: "skip" };
  const payAt = lagosTime(due, PAY_HOUR);
  return now >= payAt ? { kind: "pay" } : { kind: "wait", at: payAt };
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
