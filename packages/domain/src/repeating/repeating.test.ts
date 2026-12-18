import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { instant } from "../time/instant";
import {
  InvalidRepeatingError,
  PAUSE_AFTER_FAILURES,
  addDays,
  afterFailure,
  amountForDate,
  canMove,
  daysBetween,
  dueOn,
  failuresAfterDate,
  firstIndexOnOrAfter,
  isFinalRepeating,
  isLocalDay,
  lagosDay,
  needsSetupApproval,
  nextDue,
  repeatingTerms,
  resumeNeedsConfirmation,
  termsChanged,
  withinEnd,
  type RepeatingTerms,
  type Schedule,
} from "./repeating";

const PAYEE = "6f1c2d3e-4a5b-4c6d-8e7f-001122334455";
const TODAY = "2026-12-18";

const terms = (over: Partial<RepeatingTerms> = {}): RepeatingTerms => ({
  rail: "transfer",
  payeeId: PAYEE,
  amountKind: "fixed",
  amountMinor: 15_000_000n,
  ceilingMinor: null,
  every: "month",
  startsOn: "2027-01-31",
  ends: "never",
  endsOn: null,
  endCount: null,
  ...over,
});

const monthly = (startsOn: string): Schedule => ({
  every: "month",
  startsOn,
  ends: "never",
  endsOn: null,
  endCount: null,
});

describe("days", () => {
  it("knows real dates from look-alikes", () => {
    expect(isLocalDay("2028-02-29")).toBe(true);
    expect(isLocalDay("2027-02-29")).toBe(false);
    expect(isLocalDay("2027-13-01")).toBe(false);
    expect(isLocalDay("27-01-01")).toBe(false);
  });

  it("adds and counts days across months and years", () => {
    expect(addDays("2026-12-31", 1)).toBe("2027-01-01");
    expect(addDays("2027-03-01", -1)).toBe("2027-02-28");
    expect(daysBetween("2026-12-18", "2027-01-18")).toBe(31);
    expect(daysBetween("2027-01-18", "2026-12-18")).toBe(-31);
  });

  it("reads the Lagos day: 23:30 UTC is already tomorrow in Lagos", () => {
    expect(lagosDay(instant(Date.UTC(2026, 11, 18, 23, 30)))).toBe("2026-12-19");
    expect(lagosDay(instant(Date.UTC(2026, 11, 18, 22, 30)))).toBe("2026-12-18");
  });
});

describe("dueOn", () => {
  it("weekly dates are seven days apart", () => {
    const s = { every: "week" as const, startsOn: "2026-12-28" };
    expect([0, 1, 2].map((n) => dueOn(s, n))).toEqual(["2026-12-28", "2027-01-04", "2027-01-11"]);
  });

  it("the 31st falls on the last day of shorter months, then comes back", () => {
    const s = monthly("2027-01-31");
    expect([0, 1, 2, 3, 4].map((n) => dueOn(s, n))).toEqual([
      "2027-01-31",
      "2027-02-28",
      "2027-03-31",
      "2027-04-30",
      "2027-05-31",
    ]);
  });

  it("the 29th of February moves to the 28th in other years", () => {
    const s = { every: "year" as const, startsOn: "2028-02-29" };
    expect([0, 1, 4].map((n) => dueOn(s, n))).toEqual(["2028-02-29", "2029-02-28", "2032-02-29"]);
  });

  it("crosses into the next year", () => {
    expect(dueOn(monthly("2026-11-15"), 2)).toBe("2027-01-15");
  });

  it("every date is on or after the one before, for any start and step", () => {
    fc.assert(
      fc.property(
        fc.date({
          min: new Date(Date.UTC(2026, 0, 1)),
          max: new Date(Date.UTC(2030, 11, 31)),
          noInvalidDate: true,
        }),
        fc.constantFrom("week", "month", "year"),
        fc.integer({ min: 0, max: 60 }),
        (d, every, n) => {
          const startsOn = d.toISOString().slice(0, 10);
          const s = { every: every, startsOn };
          expect(dueOn(s, n + 1) > dueOn(s, n)).toBe(true);
        },
      ),
    );
  });

  it("firstIndexOnOrAfter finds the first date not before a day", () => {
    fc.assert(
      fc.property(
        fc.date({
          min: new Date(Date.UTC(2026, 0, 1)),
          max: new Date(Date.UTC(2028, 11, 31)),
          noInvalidDate: true,
        }),
        fc.constantFrom("week", "month", "year"),
        fc.integer({ min: -40, max: 2000 }),
        (d, every, offset) => {
          const startsOn = d.toISOString().slice(0, 10);
          const s = { every: every, startsOn };
          const day = addDays(startsOn, offset);
          const n = firstIndexOnOrAfter(s, day);
          expect(dueOn(s, n) >= day).toBe(true);
          if (n > 0) expect(dueOn(s, n - 1) < day).toBe(true);
        },
      ),
    );
  });
});

describe("ends and the next date", () => {
  it("never ends", () => {
    expect(nextDue(monthly("2027-01-31"), "2030-06-01", 999)).toBe("2030-06-30");
  });

  it("ends on a date: the last date may fall on it", () => {
    const s: Schedule = { ...monthly("2027-01-15"), ends: "on_date", endsOn: "2027-03-15" };
    expect(nextDue(s, "2027-03-01", 2)).toBe("2027-03-15");
    expect(nextDue(s, "2027-03-16", 3)).toBeNull();
  });

  it("ends after a number of payments made, so a skipped date doesn't count", () => {
    const s: Schedule = { ...monthly("2027-01-15"), ends: "after_count", endCount: 2 };
    expect(withinEnd(s, 3, 1)).toBe(true);
    expect(withinEnd(s, 3, 2)).toBe(false);
  });

  it("missed and paused dates are skipped, not caught up (rules 8 and 11)", () => {
    // Paused from February to mid-April: the next date is 15 April, once.
    expect(nextDue(monthly("2027-01-15"), "2027-04-02", 1)).toBe("2027-04-15");
  });
});

describe("repeatingTerms", () => {
  it("accepts a fixed monthly transfer", () => {
    expect(repeatingTerms(terms(), TODAY).amountMinor).toBe(15_000_000n);
  });

  it("accepts an up-to bill with a ceiling", () => {
    const t = terms({
      rail: "bill",
      amountKind: "up_to",
      ceilingMinor: 2_000_000n,
      amountMinor: 1_500_000n,
    });
    expect(repeatingTerms(t, TODAY).ceilingMinor).toBe(2_000_000n);
  });

  it.each<[string, Partial<RepeatingTerms>]>([
    ["a card", { rail: "card" as never }],
    ["a payee that isn't an id", { payeeId: "rent" }],
    ["zero", { amountMinor: 0n }],
    ["a transfer that varies", { amountKind: "up_to", ceilingMinor: 20_000_000n }],
    ["an up-to bill without a ceiling", { rail: "bill", amountKind: "up_to" }],
    ["a ceiling below the usual amount", { rail: "bill", amountKind: "up_to", ceilingMinor: 1n }],
    ["a ceiling on a fixed amount", { ceilingMinor: 20_000_000n }],
    ["every day", { every: "day" as never }],
    ["a start in the past", { startsOn: "2026-12-17" }],
    ["a start more than a year away", { startsOn: "2027-12-20" }],
    ["an end before the start", { ends: "on_date", endsOn: "2027-01-30" }],
    ["no count", { ends: "after_count" }],
    ["too many payments", { ends: "after_count", endCount: 1001 }],
    ["never with an end date", { endsOn: "2027-06-01" }],
  ])("refuses %s", (_, over) => {
    expect(() => repeatingTerms(terms(over), TODAY)).toThrow(InvalidRepeatingError);
  });

  it("a start today is fine", () => {
    expect(repeatingTerms(terms({ startsOn: TODAY }), TODAY).startsOn).toBe(TODAY);
  });

  it("any change to what, whom or when is a change (rule 3)", () => {
    const a = terms();
    expect(termsChanged(a, { ...a })).toBe(false);
    expect(termsChanged(a, { ...a, amountMinor: 15_000_001n })).toBe(true);
    expect(termsChanged(a, { ...a, startsOn: "2027-02-01" })).toBe(true);
    expect(termsChanged(a, { ...a, payeeId: "0f1c2d3e-4a5b-4c6d-8e7f-001122334455" })).toBe(true);
  });
});

describe("amounts and setup approval", () => {
  it("a bill set above its ceiling for one date waits (rule 5)", () => {
    const t = { amountKind: "up_to" as const, amountMinor: 1_500_000n, ceilingMinor: 2_000_000n };
    expect(amountForDate(t, null)).toEqual({ amountMinor: 1_500_000n, overCeiling: false });
    expect(amountForDate(t, 2_000_000n).overCeiling).toBe(false);
    expect(amountForDate(t, 2_000_001n).overCeiling).toBe(true);
  });

  it("the owner alone approves up to the desk's threshold; above it, someone else does", () => {
    expect(needsSetupApproval({ amountMinor: 60_000_000n, ceilingMinor: null }, 60_000_000n)).toBe(
      false,
    );
    expect(needsSetupApproval({ amountMinor: 60_000_001n, ceilingMinor: null }, 60_000_000n)).toBe(
      true,
    );
    // An up-to bill is judged by its ceiling.
    expect(needsSetupApproval({ amountMinor: 1n, ceilingMinor: 60_000_001n }, 60_000_000n)).toBe(
      true,
    );
  });
});

describe("states", () => {
  it("moves only along the allowed paths", () => {
    expect(canMove("awaiting_approval", "active")).toBe(true);
    expect(canMove("active", "paused")).toBe(true);
    expect(canMove("paused", "active")).toBe(true);
    expect(canMove("stopped", "active")).toBe(false);
    expect(canMove("declined", "active")).toBe(false);
    expect(canMove("awaiting_approval", "paused")).toBe(false);
  });

  it("stopped, ended and declined are final", () => {
    expect(isFinalRepeating("stopped")).toBe(true);
    expect(isFinalRepeating("paused")).toBe(false);
  });

  it("a bank change pause needs the new details confirmed (rule 10)", () => {
    expect(resumeNeedsConfirmation("bank_change")).toBe(true);
    expect(resumeNeedsConfirmation("person")).toBe(false);
  });
});

describe("failures", () => {
  const first = instant(Date.UTC(2027, 0, 31, 8));

  it("a bank or network error is tried twice more within 24 hours (rule 7)", () => {
    const one = afterFailure("transient", 1, first);
    const two = afterFailure("transient", 2, first);
    expect(one.kind).toBe("retry");
    expect(two.kind).toBe("retry");
    if (two.kind === "retry") expect(two.at - first).toBeLessThan(24 * 3_600_000);
    expect(afterFailure("transient", 3, first).kind).toBe("give_up");
  });

  it("a refusal is not tried again", () => {
    expect(afterFailure("refused", 1, first).kind).toBe("give_up");
  });

  it("pauses after three failed dates in a row; a paid date resets the count (rule 9)", () => {
    expect(failuresAfterDate(0, false)).toEqual({ inRow: 1, pause: false });
    expect(failuresAfterDate(PAUSE_AFTER_FAILURES - 1, false)).toEqual({ inRow: 3, pause: true });
    expect(failuresAfterDate(2, true)).toEqual({ inRow: 0, pause: false });
  });
});
