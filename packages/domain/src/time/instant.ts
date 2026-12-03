/**
 * Time in the domain (ADR 0003, section 2.6 and A13).
 *
 * An Instant is a whole number of milliseconds since 1970-01-01T00:00Z. The
 * domain never reads the clock: callers pass `now` in, so every rule is a
 * pure function of its inputs and every test is repeatable.
 *
 * Calendar maths runs in Lagos time. Lagos is UTC+1 all year with no
 * daylight saving, so converting is a fixed one-hour shift and no time-zone
 * library is needed. Day, hour and weekday come from Date's UTC getters on a
 * shifted copy, which needs no float rounding.
 */
import { DomainError } from "../errors";

declare const brand: unique symbol;
export type Instant = number & { readonly [brand]: "Instant" };

/** Lagos is UTC+1 with no daylight saving (ADR 0003, A3). */
export const LAGOS_OFFSET_MS = 60 * 60 * 1000;

/** Date's own limit: 8.64e15 ms either side of 1970. */
const MAX_INSTANT = 8_640_000_000_000_000;

export const MINUTES_PER_DAY = 24 * 60;

/** ISO weekday numbers: 1 is Monday, 7 is Sunday. */
export type Weekday = 1 | 2 | 3 | 4 | 5 | 6 | 7;

export class InvalidInstantError extends DomainError {
  readonly code = "invalid_instant";

  constructor(readonly value: unknown) {
    super(`An instant must be whole milliseconds within Date's range, got ${String(value)}`);
  }
}

export function isInstant(value: unknown): value is Instant {
  return Number.isSafeInteger(value) && Math.abs(value as number) <= MAX_INSTANT;
}

/** The only way in: whole milliseconds within Date's range. */
export function instant(ms: number): Instant {
  if (!isInstant(ms)) {
    throw new InvalidInstantError(ms);
  }
  return ms;
}

/** What a Lagos wall clock shows at this instant. */
export interface LagosParts {
  readonly year: number;
  /** 1 to 12. */
  readonly month: number;
  /** 1 to 31. */
  readonly day: number;
  readonly weekday: Weekday;
  /** Minutes since Lagos midnight, 0 to 1439. */
  readonly minuteOfDay: number;
}

export function lagosParts(at: Instant): LagosParts {
  const shifted = new Date(at + LAGOS_OFFSET_MS);
  const utcDay = shifted.getUTCDay(); // 0 is Sunday
  return {
    year: shifted.getUTCFullYear(),
    month: shifted.getUTCMonth() + 1,
    day: shifted.getUTCDate(),
    weekday: (utcDay === 0 ? 7 : utcDay) as Weekday,
    minuteOfDay: shifted.getUTCHours() * 60 + shifted.getUTCMinutes(),
  };
}

/**
 * The instant of Lagos midnight starting the given calendar date. Day and
 * month may overflow (day 32, month 13); Date.UTC rolls them forward, which
 * is how "the next day" and "the next month" are computed.
 */
export function lagosMidnight(year: number, month: number, day: number): Instant {
  return instant(Date.UTC(year, month - 1, day) - LAGOS_OFFSET_MS);
}
