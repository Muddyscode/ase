import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { instant, type Instant } from "../time/instant";
import { lagosDay, type Schedule } from "./repeating";
import {
  PAY_HOUR,
  afterAttempt,
  attemptKey,
  attemptOutcome,
  heldStep,
  isFinalRun,
  lagosTime,
  nextRunStep,
  upcomingStep,
} from "./runs";

const at = (iso: string): Instant => instant(Date.parse(iso));

const monthly: Schedule = {
  every: "month",
  startsOn: "2026-12-20",
  ends: "never",
  endsOn: null,
  endCount: null,
};

describe("lagosTime", () => {
  it("is the hour on the Lagos clock, an hour ahead of UTC", () => {
    expect(lagosTime("2026-12-20", PAY_HOUR)).toBe(at("2026-12-20T08:00:00Z"));
    expect(lagosTime("2026-12-20", 0)).toBe(at("2026-12-19T23:00:00Z"));
  });

  it("falls on the same Lagos day it was asked for", () => {
    fc.assert(
      fc.property(
        fc.date({ min: new Date("2000-01-01"), max: new Date("2099-12-31"), noInvalidDate: true }),
        fc.integer({ min: 0, max: 23 }),
        (d, hour) => {
          const day = lagosDay(instant(d.getTime()));
          expect(lagosDay(lagosTime(day, hour))).toBe(day);
        },
      ),
    );
  });
});

describe("nextRunStep", () => {
  it("waits until 09:00 three days before, then plans the date (unit 61, rule 1)", () => {
    expect(nextRunStep(monthly, 0, null, at("2026-12-16T12:00:00Z"))).toEqual({
      kind: "wait",
      at: lagosTime("2026-12-17", PAY_HOUR),
    });
    expect(nextRunStep(monthly, 0, null, at("2026-12-17T08:00:00Z"))).toEqual({
      kind: "plan",
      due: "2026-12-20",
    });
  });

  it("plans a date at once when it is nearer than three days", () => {
    expect(nextRunStep(monthly, 0, null, at("2026-12-20T07:59:00Z"))).toEqual({
      kind: "plan",
      due: "2026-12-20",
    });
  });

  it("never takes a date that already has a row", () => {
    // The 20 December date was handled; the next is 20 January.
    expect(nextRunStep(monthly, 1, "2026-12-20", at("2026-12-20T10:00:00Z"))).toEqual({
      kind: "wait",
      at: lagosTime("2027-01-17", PAY_HOUR),
    });
  });

  it("skips a date whose day passed with no row, and never adds it to the next (rule 8)", () => {
    // Down from 19 to 22 December: the 20th is gone, the next is 20 January.
    const step = nextRunStep(monthly, 0, null, at("2026-12-22T10:00:00Z"));
    expect(step).toEqual({ kind: "wait", at: lagosTime("2027-01-17", PAY_HOUR) });
  });

  it("ends once the schedule has no more dates", () => {
    const twice: Schedule = { ...monthly, ends: "after_count", endCount: 2 };
    expect(nextRunStep(twice, 2, "2027-01-20", at("2027-01-21T10:00:00Z"))).toEqual({
      kind: "end",
    });
    const until: Schedule = { ...monthly, ends: "on_date", endsOn: "2027-01-31" };
    expect(nextRunStep(until, 2, "2027-01-20", at("2027-01-21T10:00:00Z"))).toEqual({
      kind: "end",
    });
  });

  it("never returns a date before today or one already taken", () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 0, max: 800 }),
        fc.integer({ min: 0, max: 86_399 }),
        fc.option(fc.integer({ min: 0, max: 800 }), { nil: null }),
        (dayOffset, second, lastOffset) => {
          const now = instant(at("2026-12-01T00:00:00Z") + dayOffset * 86_400_000 + second * 1000);
          const lastDue =
            lastOffset === null
              ? null
              : lagosDay(instant(at("2026-12-01T12:00:00Z") + lastOffset * 86_400_000));
          const step = nextRunStep(monthly, 0, lastDue, now);
          if (step.kind === "plan") {
            expect(step.due >= lagosDay(now)).toBe(true);
            if (lastDue !== null) expect(step.due > lastDue).toBe(true);
          }
          if (step.kind === "wait") expect(step.at > now).toBe(true);
        },
      ),
    );
  });
});

describe("upcomingStep", () => {
  it("reminds from 09:00 the day before, pays from 09:00 on the day, skips after", () => {
    expect(upcomingStep("2026-12-20", at("2026-12-18T12:00:00Z"), false)).toEqual({
      kind: "wait",
      at: lagosTime("2026-12-19", PAY_HOUR),
    });
    expect(upcomingStep("2026-12-20", at("2026-12-19T08:00:00Z"), false)).toEqual({
      kind: "remind",
    });
    expect(upcomingStep("2026-12-20", at("2026-12-19T08:00:00Z"), true)).toEqual({
      kind: "wait",
      at: lagosTime("2026-12-20", PAY_HOUR),
    });
    expect(upcomingStep("2026-12-20", at("2026-12-20T09:00:00Z"), false)).toEqual({ kind: "pay" });
    expect(upcomingStep("2026-12-20", at("2026-12-21T09:00:00Z"), true)).toEqual({ kind: "skip" });
  });
});

describe("heldStep (unit 61)", () => {
  const since = at("2026-12-20T08:00:00Z");
  it("looks again every 4 hours and declines after 72", () => {
    expect(heldStep(since, since, at("2026-12-20T10:00:00Z"))).toEqual({
      kind: "wait",
      at: at("2026-12-20T12:00:00Z"),
    });
    expect(heldStep(since, since, at("2026-12-20T12:00:00Z"))).toEqual({ kind: "recheck" });
    expect(heldStep(since, at("2026-12-23T06:00:00Z"), at("2026-12-23T07:00:00Z"))).toEqual({
      kind: "wait",
      at: at("2026-12-23T08:00:00Z"),
    });
    expect(heldStep(since, since, at("2026-12-23T08:00:00Z"))).toEqual({ kind: "decline" });
  });
});

describe("attemptOutcome", () => {
  it("reads a settled payment as paid", () => {
    expect(attemptOutcome("settled", null)).toEqual({ kind: "paid" });
  });

  it("reads a no, an expiry or a void as declined, not a failure", () => {
    for (const s of ["rejected", "expired", "voided"]) {
      expect(attemptOutcome(s, null)).toEqual({ kind: "declined" });
    }
  });

  it("keeps waiting while the payment is on its way or with a person", () => {
    for (const s of [
      "evaluating",
      "awaiting_approval",
      "approved",
      "executing",
      "confirming",
      "needs_attention",
    ]) {
      expect(attemptOutcome(s, null)).toEqual({ kind: "pending" });
    }
  });

  it("treats a blocked payment and a bank refusal as refused (rule 7)", () => {
    expect(attemptOutcome("blocked", null)).toMatchObject({ kind: "failed", failure: "refused" });
    expect(attemptOutcome("failed", "payout_refused")).toMatchObject({ failure: "refused" });
    expect(attemptOutcome("failed", "payee_missing")).toMatchObject({ failure: "refused" });
    expect(attemptOutcome("failed", "owner_gone")).toMatchObject({ failure: "refused" });
  });

  it("treats any other failure as a bank or network error", () => {
    expect(attemptOutcome("failed", "payout_failed")).toEqual({
      kind: "failed",
      failure: "transient",
      code: "payout_failed",
    });
    expect(attemptOutcome("failed", null)).toMatchObject({ failure: "transient", code: "failed" });
  });
});

describe("afterAttempt", () => {
  const first = at("2026-12-20T08:00:00Z");

  it("retries a bank error twice within 24 hours", () => {
    expect(afterAttempt("transient", 1, first, 0)).toEqual({
      kind: "retry",
      at: instant(first + 3_600_000),
    });
    expect(afterAttempt("transient", 2, first, 0)).toEqual({
      kind: "retry",
      at: instant(first + 6 * 3_600_000),
    });
    expect(afterAttempt("transient", 3, first, 0)).toEqual({
      kind: "give_up",
      failuresInRow: 1,
      pause: false,
    });
  });

  it("never retries a refusal", () => {
    expect(afterAttempt("refused", 1, first, 0)).toMatchObject({ kind: "give_up" });
  });

  it("pauses on the third failed date in a row (rule 9)", () => {
    expect(afterAttempt("refused", 1, first, 2)).toEqual({
      kind: "give_up",
      failuresInRow: 3,
      pause: true,
    });
  });
});

describe("runs", () => {
  it("knows its final states", () => {
    expect(isFinalRun("paid")).toBe(true);
    expect(isFinalRun("skipped")).toBe(true);
    expect(isFinalRun("retry_wait")).toBe(false);
    expect(isFinalRun("upcoming")).toBe(false);
  });

  it("keys each attempt apart", () => {
    expect(attemptKey("r1", "2026-12-20", 1)).toBe("repeating:r1:2026-12-20:1");
    expect(attemptKey("r1", "2026-12-20", 2)).not.toBe(attemptKey("r1", "2026-12-20", 1));
  });
});
