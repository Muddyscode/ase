import { describe, expect, it } from "vitest";
import { instant } from "../time/instant";
import type { Decision, DecisionCheck } from "./merge";
import type { Outcome } from "./outcome";
import { withPause } from "./pause-check";
import {
  inNight,
  localClock,
  personReasons,
  withPersonRules,
  type PersonRuleFacts,
} from "./person-check";

const check = (rule: string) =>
  ({ rule, outcome: "pass", code: null, message: rule, details: {} }) as unknown as DecisionCheck;
const decision = (outcome: Outcome): Decision => ({
  outcome,
  checks: ["agent_active", "fx_rate"].map(check),
});

/** 14:00 in Lagos (UTC+1) on 18 December 2026. */
const DAY = instant(Date.UTC(2026, 11, 18, 13, 0));
/** 23:30 in Lagos. */
const NIGHT = instant(Date.UTC(2026, 11, 18, 22, 30));
const HOUR = 3_600_000;

const known: PersonRuleFacts = {
  payeeHasSettled: true,
  bankChangedAt: null,
  bankChangeHoldHours: 24,
  nightStarts: "22:00",
  nightEnds: "06:00",
  timezone: "Africa/Lagos",
  allowNight: false,
};

describe("the night", () => {
  it("reads the clock in the ladder's time zone", () => {
    expect(localClock(DAY, "Africa/Lagos")).toBe("14:00");
    expect(localClock(NIGHT, "Africa/Lagos")).toBe("23:30");
    expect(localClock(NIGHT, "UTC")).toBe("22:30");
  });

  it("runs across midnight, starting at its start and ending before its end", () => {
    expect(inNight("22:00", "22:00", "06:00")).toBe(true);
    expect(inNight("03:15", "22:00", "06:00")).toBe(true);
    expect(inNight("05:59", "22:00", "06:00")).toBe(true);
    expect(inNight("06:00", "22:00", "06:00")).toBe(false);
    expect(inNight("21:59", "22:00", "06:00")).toBe(false);
    // A night that doesn't cross midnight, and Postgres's "HH:MM:SS".
    expect(inNight("02:00", "01:00:00", "05:00:00")).toBe(true);
    expect(inNight("23:00", "01:00", "05:00")).toBe(false);
  });
});

describe("rule 13: payments that always need a person", () => {
  it("leaves a decision alone when none applies", () => {
    const d = decision("approve");
    expect(withPersonRules(d, known, DAY)).toBe(d);
    // A card pays a merchant: there is no payee to be new.
    expect(withPersonRules(d, { ...known, payeeHasSettled: null }, DAY)).toBe(d);
  });

  it("asks a person for the first payment to a payee", () => {
    const out = withPersonRules(decision("approve"), { ...known, payeeHasSettled: false }, DAY);
    expect(out.outcome).toBe("review");
    expect(out.checks.at(-1)).toMatchObject({
      rule: "needs_person",
      outcome: "review",
      details: { first_payment: true, night: false, bank_change_hold_until: null },
    });
  });

  it("asks a person at night unless the mandate allows night payments", () => {
    const night = withPersonRules(decision("approve"), known, NIGHT);
    expect(night.outcome).toBe("review");
    expect(night.checks.at(-1)?.details).toMatchObject({ night: true, local_time: "23:30" });
    const allowed = decision("approve");
    expect(withPersonRules(allowed, { ...known, allowNight: true }, NIGHT)).toBe(allowed);
  });

  it("asks a person while new bank details are on hold, and not after", () => {
    const changedAt = instant(DAY - 2 * HOUR);
    const facts = { ...known, bankChangedAt: changedAt };
    const held = withPersonRules(decision("approve"), facts, DAY);
    expect(held.outcome).toBe("review");
    expect(held.checks.at(-1)?.details).toMatchObject({
      bank_change_hold_until: new Date(changedAt + 24 * HOUR).toISOString(),
    });
    const later = instant(changedAt + 24 * HOUR);
    expect(personReasons(facts, later).holdUntil).toBeNull();
    expect(personReasons({ ...facts, bankChangeHoldHours: 48 }, later).holdUntil).toBe(
      changedAt + 48 * HOUR,
    );
  });

  it("never loosens: a review or a block stays as it was", () => {
    const facts = { ...known, payeeHasSettled: false };
    expect(withPersonRules(decision("review"), facts, DAY).outcome).toBe("review");
    expect(withPersonRules(decision("block"), facts, DAY).outcome).toBe("block");
  });

  it("names every reason once, and keeps the pause last", () => {
    const facts = { ...known, payeeHasSettled: false, bankChangedAt: instant(NIGHT - HOUR) };
    const once = withPersonRules(decision("approve"), facts, NIGHT);
    const twice = withPersonRules(once, facts, NIGHT);
    expect(twice.checks.filter((c) => c.rule === "needs_person")).toHaveLength(1);
    expect(twice.checks.at(-1)?.message).toMatch(/first payment.*on hold.*23:30 at night/);
    const paused = withPause(twice, { pausedUntil: null });
    expect(paused.checks.map((c) => c.rule)).toEqual([
      "agent_active",
      "fx_rate",
      "needs_person",
      "workspace_paused",
    ]);
  });
});
