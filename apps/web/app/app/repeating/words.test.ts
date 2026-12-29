import type { v1 } from "@ase/contracts";
import { describe, expect, it } from "vitest";
import {
  amountWords,
  byNext,
  canAnswer,
  canControl,
  canPassLimit,
  limitListWords,
  dayWords,
  endsWords,
  isLive,
  lagosToday,
  scheduleWords,
  standing,
} from "./words";

const OWNER = "00000000-0000-4000-8000-000000000001";
const APPROVER = "00000000-0000-4000-8000-000000000002";
const N = (minor: string) => ({ minor, currency: "NGN" as const });

function terms(over: Partial<v1.RepeatingTermsWire> = {}): v1.RepeatingTermsWire {
  return {
    id: "00000000-0000-4000-8000-0000000000a1",
    version: 1,
    kind: "transfer",
    payeeId: "00000000-0000-4000-8000-0000000000b1",
    amount: N("2500000"),
    upTo: null,
    every: "month",
    startsOn: "2026-12-31",
    ends: { kind: "never" },
    state: "approved",
    proposedBy: OWNER,
    createdAt: "2026-12-18T10:00:00.000Z",
    decidedAt: "2026-12-18T10:00:00.000Z",
    answers: [],
    ...over,
  };
}

function item(over: Partial<v1.RepeatingItem> = {}): v1.RepeatingItem {
  return {
    id: "00000000-0000-4000-8000-0000000000c1",
    name: "Rent",
    status: "active",
    pauseReason: null,
    paidCount: 0,
    failuresInRow: 0,
    createdBy: OWNER,
    createdAt: "2026-12-18T10:00:00.000Z",
    endedAt: null,
    payee: {
      id: "00000000-0000-4000-8000-0000000000b1",
      name: "Landlord",
      kind: "bank_account",
      status: "active",
    },
    current: terms(),
    pending: null,
    next: { dueOn: "2026-12-31", amount: N("2500000"), overCeiling: false },
    dateAmounts: [],
    limitCheck: null,
    ...over,
  };
}

describe("dayWords", () => {
  it("reads a calendar day without a zone", () => {
    expect(dayWords("2026-12-31")).toBe("31 Dec 2026");
    expect(dayWords("2027-01-01")).toBe("1 Jan 2027");
  });
  it("gives back anything that isn't a day", () => {
    expect(dayWords("soon")).toBe("soon");
    expect(dayWords("2026-13-01")).toBe("2026-13-01");
  });
});

describe("scheduleWords", () => {
  it("names the weekday of the start date", () => {
    // 18 Dec 2026 is a Friday.
    expect(scheduleWords({ every: "week", startsOn: "2026-12-18" })).toBe("Every Friday");
  });
  it("says what happens on the 29th to the 31st in shorter months (rule 2)", () => {
    expect(scheduleWords({ every: "month", startsOn: "2026-12-31" })).toBe(
      "Every month on the 31st, or the last day of a shorter month",
    );
    expect(scheduleWords({ every: "month", startsOn: "2026-12-02" })).toBe(
      "Every month on the 2nd",
    );
    expect(scheduleWords({ every: "month", startsOn: "2026-12-13" })).toBe(
      "Every month on the 13th",
    );
  });
  it("handles 29 February in a year", () => {
    expect(scheduleWords({ every: "year", startsOn: "2028-02-29" })).toBe(
      "Every year on 29 Feb, or 28 Feb when there is none",
    );
    expect(scheduleWords({ every: "year", startsOn: "2027-03-01" })).toBe("Every year on 1 Mar");
  });
});

describe("endsWords and amountWords", () => {
  it("says how it ends", () => {
    expect(endsWords({ kind: "never" })).toBe("Until it is stopped");
    expect(endsWords({ kind: "on_date", on: "2027-06-30" })).toBe("Until 30 Jun 2027");
    expect(endsWords({ kind: "after_count", count: 1 })).toBe("Once");
    expect(endsWords({ kind: "after_count", count: 12 })).toBe("12 payments");
  });
  it("shows the limit of a bill that varies (rule 5)", () => {
    expect(amountWords(terms({ amount: N("1800000"), upTo: N("2500000") }))).toMatch(
      /^Usually .*18,000.*, up to .*25,000/,
    );
  });
});

describe("standing", () => {
  it("is running with a next date", () => {
    expect(standing(item())).toMatchObject({ words: "Running", tone: "paid" });
  });
  it("says a date above its limit waits", () => {
    const s = standing(item({ next: { dueOn: "2026-12-31", amount: N("1"), overCeiling: true } }));
    expect(s.tone).toBe("wait");
    expect(s.detail).toContain("nothing is paid until an owner allows that one payment");
  });
  it("tells the three kinds of pause apart", () => {
    expect(standing(item({ status: "paused", pauseReason: "failures" })).tone).toBe("blocked");
    expect(standing(item({ status: "paused", pauseReason: "bank_change" })).words).toMatch(
      /bank details/,
    );
    expect(standing(item({ status: "paused", pauseReason: "person" })).words).toBe("Paused");
  });
  it("shows a change that waits while the old terms run (rule 3)", () => {
    const s = standing(item({ pending: terms({ state: "awaiting_approval", version: 2 }) }));
    expect(s.words).toBe("Change waiting");
  });
});

describe("who may do what", () => {
  const waiting = item({
    status: "awaiting_approval",
    current: null,
    next: null,
    pending: terms({ state: "awaiting_approval" }),
  });
  it("lets an approver answer what the owner set up", () => {
    expect(canAnswer(waiting, APPROVER, "approver")).toBe(true);
  });
  it("never lets the person who set it up approve it", () => {
    expect(canAnswer(waiting, OWNER, "owner")).toBe(false);
  });
  it("doesn't ask twice", () => {
    const answered = {
      ...waiting,
      pending: terms({
        state: "awaiting_approval",
        answers: [{ userId: APPROVER, step: 1, answer: "approve" }],
      }),
    };
    expect(canAnswer(answered, APPROVER, "approver")).toBe(false);
  });
  it("keeps payers, viewers and developers to reading", () => {
    expect(canAnswer(waiting, APPROVER, "payer")).toBe(false);
    expect(canControl(item(), "finance_viewer")).toBe(false);
    expect(canControl(item(), "developer")).toBe(false);
  });
  it("lets the owner or an approver pause, resume and stop while it can pay (rule 11)", () => {
    expect(canControl(item(), "owner")).toBe(true);
    expect(canControl(item({ status: "paused" }), "approver")).toBe(true);
    expect(canControl(item({ status: "stopped" }), "owner")).toBe(false);
    expect(canControl(waiting, "owner")).toBe(false);
  });
});

describe("order and what the home shows", () => {
  it("puts waiting ones first, then the soonest date, then paused, then finished", () => {
    const later = item({
      id: "00000000-0000-4000-8000-0000000000c2",
      name: "Fees",
      next: { dueOn: "2027-01-05", amount: N("1"), overCeiling: false },
    });
    const soon = item({ id: "00000000-0000-4000-8000-0000000000c3", name: "Rent" });
    const paused = item({ id: "00000000-0000-4000-8000-0000000000c4", status: "paused" });
    const ended = item({ id: "00000000-0000-4000-8000-0000000000c5", status: "ended" });
    const waiting = item({
      id: "00000000-0000-4000-8000-0000000000c6",
      status: "awaiting_approval",
      next: null,
    });
    const sorted = [ended, paused, later, soon, waiting].sort(byNext).map((i) => i.id);
    expect(sorted).toEqual([waiting.id, soon.id, later.id, paused.id, ended.id]);
  });
  it("leaves finished ones off the home", () => {
    expect(isLive(item({ status: "ended" }))).toBe(false);
    expect(isLive(item({ status: "stopped" }))).toBe(false);
    expect(isLive(item({ status: "declined" }))).toBe(false);
    expect(isLive(item({ status: "paused" }))).toBe(true);
  });
});

describe("lagosToday", () => {
  it("rolls over at 23:00 UTC, midnight in Lagos", () => {
    expect(lagosToday(Date.parse("2026-12-18T22:59:00Z"))).toBe("2026-12-18");
    expect(lagosToday(Date.parse("2026-12-18T23:00:00Z"))).toBe("2026-12-19");
  });
});

describe("a limit that stops a date (unit 61)", () => {
  const check = (over: Partial<NonNullable<v1.RepeatingItem["limitCheck"]>> = {}) => ({
    dueOn: "2026-12-31",
    state: "held" as const,
    limits: ["period_budget" as const],
    passed: [] as v1.PassableLimitName[],
    passedBy: null,
    heldSince: "2026-12-31T08:00:00.000Z",
    declinesAt: "2027-01-03T08:00:00.000Z",
    ...over,
  });

  it("names the limits in plain words", () => {
    expect(limitListWords(["period_budget"])).toBe("The budget");
    expect(limitListWords(["single_payment_cap", "velocity", "time_window"])).toBe(
      "The most for one payment, the number of payments an hour and the hours payments may go out",
    );
    expect(limitListWords(["approval_threshold"])).toBe("The amount you approved");
  });

  it("shows a held date as waiting for an owner", () => {
    const s = standing(item({ limitCheck: check() }));
    expect(s.words).toBe("Waiting for an owner");
    expect(s.tone).toBe("blocked");
    expect(s.detail).toContain("The budget stops the 31 Dec 2026 payment");
  });

  it("warns three days ahead", () => {
    const s = standing(item({ limitCheck: check({ state: "upcoming", heldSince: null }) }));
    expect(s.words).toBe("A limit may stop it");
    expect(s.tone).toBe("wait");
  });

  it("goes back to running once an owner passed every limit", () => {
    const s = standing(item({ limitCheck: check({ passed: ["period_budget"], passedBy: OWNER }) }));
    expect(s.words).toBe("Running");
  });

  it("lets only an owner pass it, once, while it runs", () => {
    const held = item({ limitCheck: check() });
    expect(canPassLimit(held, "owner")).toBe(true);
    expect(canPassLimit(held, "approver")).toBe(false);
    expect(canPassLimit(item({ status: "paused", limitCheck: check() }), "owner")).toBe(false);
    expect(canPassLimit(item(), "owner")).toBe(false);
    const done = item({ limitCheck: check({ passed: ["period_budget"], passedBy: OWNER }) });
    expect(canPassLimit(done, "owner")).toBe(false);
  });
});
