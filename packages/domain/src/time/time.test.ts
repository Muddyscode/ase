import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { instant, InvalidInstantError, lagosParts, type Instant } from "./instant";
import {
  InvalidTimeWindowError,
  isWithinWindow,
  periodWindow,
  timeWindow,
  type Period,
  type TimeWindow,
} from "./period";

/** An instant from a Lagos wall-clock time (UTC+1). */
const lagos = (y: number, mo: number, d: number, h = 0, mi = 0): Instant =>
  instant(Date.UTC(y, mo - 1, d, h, mi) - 3_600_000);

const iso = (at: Instant) => new Date(at).toISOString();

describe("instant", () => {
  it.each([1.5, Number.NaN, Infinity, 8.64e15 + 1, "1" as unknown as number])(
    "rejects %s",
    (value) => {
      expect(() => instant(value)).toThrow(InvalidInstantError);
    },
  );

  it("reads the Lagos wall clock, one hour ahead of UTC", () => {
    // 2026-12-01T23:30Z is 00:30 on Wednesday 2 December in Lagos.
    expect(lagosParts(instant(Date.UTC(2026, 11, 1, 23, 30)))).toEqual({
      year: 2026,
      month: 12,
      day: 2,
      weekday: 3,
      minuteOfDay: 30,
    });
  });
});

describe("periodWindow", () => {
  const rows: Array<[string, Period, Instant, string, string]> = [
    // Lagos midnight is 23:00 UTC the day before.
    [
      "day, midday",
      "day",
      lagos(2026, 12, 2, 12),
      "2026-12-01T23:00:00.000Z",
      "2026-12-02T23:00:00.000Z",
    ],
    [
      "day, first minute",
      "day",
      lagos(2026, 12, 2, 0, 0),
      "2026-12-01T23:00:00.000Z",
      "2026-12-02T23:00:00.000Z",
    ],
    [
      "day, last minute",
      "day",
      lagos(2026, 12, 2, 23, 59),
      "2026-12-01T23:00:00.000Z",
      "2026-12-02T23:00:00.000Z",
    ],
    [
      "week, Wednesday",
      "week",
      lagos(2026, 12, 2, 12),
      "2026-11-29T23:00:00.000Z",
      "2026-12-06T23:00:00.000Z",
    ],
    [
      "week, Monday 00:00",
      "week",
      lagos(2026, 11, 30, 0, 0),
      "2026-11-29T23:00:00.000Z",
      "2026-12-06T23:00:00.000Z",
    ],
    [
      "week, Sunday 23:59",
      "week",
      lagos(2026, 12, 6, 23, 59),
      "2026-11-29T23:00:00.000Z",
      "2026-12-06T23:00:00.000Z",
    ],
    [
      "week, across new year",
      "week",
      lagos(2026, 1, 1, 9),
      "2025-12-28T23:00:00.000Z",
      "2026-01-04T23:00:00.000Z",
    ],
    [
      "month, December",
      "month",
      lagos(2026, 12, 2, 12),
      "2026-11-30T23:00:00.000Z",
      "2026-12-31T23:00:00.000Z",
    ],
    [
      "month, leap February",
      "month",
      lagos(2024, 2, 29, 23, 59),
      "2024-01-31T23:00:00.000Z",
      "2024-02-29T23:00:00.000Z",
    ],
    [
      "month, plain February",
      "month",
      lagos(2026, 2, 10),
      "2026-01-31T23:00:00.000Z",
      "2026-02-28T23:00:00.000Z",
    ],
  ];

  it.each(rows)("%s", (_name, period, now, start, end) => {
    const w = periodWindow(period, now);
    expect([iso(w.start), iso(w.end)]).toEqual([start, end]);
  });

  it("puts 23:30 UTC in the next Lagos day", () => {
    const w = periodWindow("day", instant(Date.UTC(2026, 11, 1, 23, 30)));
    expect(iso(w.start)).toBe("2026-12-01T23:00:00.000Z");
  });

  it("property: now always falls inside its own window, for every period", () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 0, max: 4_102_444_800_000 }), // 1970 to 2100
        fc.constantFrom<Period>("day", "week", "month"),
        (ms, period) => {
          const now = instant(ms);
          const w = periodWindow(period, now);
          expect(w.start <= now && now < w.end).toBe(true);
          // Windows are contiguous: the next one starts where this one ends.
          expect(periodWindow(period, w.end).start).toBe(w.end);
        },
      ),
    );
  });
});

describe("timeWindow", () => {
  const weekdays = (s: number, e: number): TimeWindow =>
    timeWindow({ days: [1, 2, 3, 4, 5], startMinute: s, endMinute: e });
  const nights = timeWindow({ days: [5], startMinute: 22 * 60, endMinute: 6 * 60 });

  const rows: Array<[string, TimeWindow, Instant, boolean]> = [
    ["inside, Wednesday 12:00", weekdays(480, 1200), lagos(2026, 12, 2, 12), true],
    ["start is inclusive, 08:00", weekdays(480, 1200), lagos(2026, 12, 2, 8, 0), true],
    ["before start, 07:59", weekdays(480, 1200), lagos(2026, 12, 2, 7, 59), false],
    ["end is exclusive, 20:00", weekdays(480, 1200), lagos(2026, 12, 2, 20, 0), false],
    ["wrong day, Saturday 12:00", weekdays(480, 1200), lagos(2026, 12, 5, 12), false],
    ["until midnight, 23:59", weekdays(480, 1440), lagos(2026, 12, 2, 23, 59), true],
    ["wrapping, Friday 23:00", nights, lagos(2026, 12, 4, 23), true],
    ["wrapping, Saturday 05:59 belongs to Friday", nights, lagos(2026, 12, 5, 5, 59), true],
    ["wrapping, Saturday 06:00 is over", nights, lagos(2026, 12, 5, 6, 0), false],
    ["wrapping, Saturday 23:00 is not Friday", nights, lagos(2026, 12, 5, 23), false],
    ["wrapping, Friday 05:00 belongs to Thursday", nights, lagos(2026, 12, 4, 5), false],
  ];

  it.each(rows)("%s", (_name, window, now, expected) => {
    expect(isWithinWindow(window, now)).toBe(expected);
  });

  it("wraps Sunday night into Monday morning", () => {
    const sunday = timeWindow({ days: [7], startMinute: 1380, endMinute: 60 });
    expect(isWithinWindow(sunday, lagos(2026, 11, 30, 0, 30))).toBe(true);
  });

  it("sorts and de-duplicates days, and freezes", () => {
    const w = timeWindow({ days: [5, 1, 5], startMinute: 0, endMinute: 1440 });
    expect(w.days).toEqual([1, 5]);
    expect(Object.isFrozen(w) && Object.isFrozen(w.days)).toBe(true);
  });

  it.each([
    ["no days", { days: [], startMinute: 0, endMinute: 60 }],
    ["day 0", { days: [0], startMinute: 0, endMinute: 60 }],
    ["day 8", { days: [8], startMinute: 0, endMinute: 60 }],
    ["start 1440", { days: [1], startMinute: 1440, endMinute: 60 }],
    ["start negative", { days: [1], startMinute: -1, endMinute: 60 }],
    ["end 0", { days: [1], startMinute: 60, endMinute: 0 }],
    ["end 1441", { days: [1], startMinute: 60, endMinute: 1441 }],
    ["start equals end", { days: [1], startMinute: 60, endMinute: 60 }],
    ["fractional minute", { days: [1], startMinute: 0.5, endMinute: 60 }],
  ])("rejects %s", (_name, input) => {
    expect(() => timeWindow(input as unknown as TimeWindow)).toThrow(InvalidTimeWindowError);
  });
});
