/**
 * Budget periods and time windows, in Lagos time (ADR 0003, section 2.6).
 */
import { DomainError } from "../errors";
import { lagosMidnight, lagosParts, MINUTES_PER_DAY, type Instant, type Weekday } from "./instant";

export const PERIODS = ["day", "week", "month"] as const;
export type Period = (typeof PERIODS)[number];

export function isPeriod(value: unknown): value is Period {
  return typeof value === "string" && (PERIODS as readonly string[]).includes(value);
}

/** A half-open window: start is included, end is not. */
export interface PeriodWindow {
  readonly start: Instant;
  readonly end: Instant;
}

/**
 * The calendar period containing `now`: a Lagos day, a Monday-to-Monday
 * week, or a calendar month. The use case queries spend in exactly this
 * window, so the policy and the query can never disagree about it.
 */
export function periodWindow(period: Period, now: Instant): PeriodWindow {
  const { year, month, day, weekday } = lagosParts(now);
  switch (period) {
    case "day":
      return Object.freeze({
        start: lagosMidnight(year, month, day),
        end: lagosMidnight(year, month, day + 1),
      });
    case "week": {
      const monday = day - (weekday - 1);
      return Object.freeze({
        start: lagosMidnight(year, month, monday),
        end: lagosMidnight(year, month, monday + 7),
      });
    }
    case "month":
      return Object.freeze({
        start: lagosMidnight(year, month, 1),
        end: lagosMidnight(year, month + 1, 1),
      });
  }
}

/**
 * When an agent may spend: these weekdays, from `startMinute` (inclusive)
 * to `endMinute` (exclusive), Lagos time. If `endMinute` is less than
 * `startMinute` the window wraps past midnight, and `days` names the day it
 * starts on. `endMinute` may be 1440 to mean "until midnight".
 */
export interface TimeWindow {
  readonly days: readonly Weekday[];
  readonly startMinute: number;
  readonly endMinute: number;
}

export class InvalidTimeWindowError extends DomainError {
  readonly code = "invalid_time_window";
}

const WEEKDAYS: readonly Weekday[] = [1, 2, 3, 4, 5, 6, 7];

function isWeekday(value: unknown): value is Weekday {
  return (WEEKDAYS as readonly unknown[]).includes(value);
}

/** Validate and freeze. Days are de-duplicated and sorted. */
export function timeWindow(input: TimeWindow): TimeWindow {
  const { startMinute, endMinute } = input;
  // Typed callers can only pass Weekday[]; the checks guard untyped ones
  // (from Unit 4, mandates arrive from database rows).
  const days: unknown = input.days;
  if (!Array.isArray(days) || days.length === 0) {
    throw new InvalidTimeWindowError("A time window needs at least one day");
  }
  for (const d of days as readonly unknown[]) {
    if (!isWeekday(d)) {
      throw new InvalidTimeWindowError(`Days are 1 (Monday) to 7 (Sunday), got ${String(d)}`);
    }
  }
  if (!Number.isSafeInteger(startMinute) || startMinute < 0 || startMinute >= MINUTES_PER_DAY) {
    throw new InvalidTimeWindowError("startMinute must be a whole number from 0 to 1439");
  }
  if (!Number.isSafeInteger(endMinute) || endMinute < 1 || endMinute > MINUTES_PER_DAY) {
    throw new InvalidTimeWindowError("endMinute must be a whole number from 1 to 1440");
  }
  if (startMinute === endMinute) {
    throw new InvalidTimeWindowError("startMinute and endMinute must differ");
  }
  const unique = WEEKDAYS.filter((d) => (days as readonly unknown[]).includes(d));
  return Object.freeze({ days: Object.freeze(unique), startMinute, endMinute });
}

function previousWeekday(day: Weekday): Weekday {
  return day === 1 ? 7 : ((day - 1) as Weekday);
}

export function isWithinWindow(window: TimeWindow, now: Instant): boolean {
  const { weekday, minuteOfDay } = lagosParts(now);
  const { days, startMinute, endMinute } = window;
  if (startMinute < endMinute) {
    return days.includes(weekday) && minuteOfDay >= startMinute && minuteOfDay < endMinute;
  }
  // Wraps past midnight: the evening part belongs to today, the early
  // morning part to the window that started yesterday.
  return (
    (days.includes(weekday) && minuteOfDay >= startMinute) ||
    (days.includes(previousWeekday(weekday)) && minuteOfDay < endMinute)
  );
}
