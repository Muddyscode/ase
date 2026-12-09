import { describe, expect, it } from "vitest";
import {
  COMMITTED_STATUSES,
  FINAL_STATUSES,
  INTENT_STATUSES,
  INTENT_TRANSITIONS,
  canTransition,
  decisionPath,
  isIntentStatus,
  statusForOutcome,
} from "./intent";

describe("the spend-intent lifecycle", () => {
  it("names only known statuses, with no duplicate moves", () => {
    for (const [from, to] of INTENT_TRANSITIONS) {
      expect(isIntentStatus(from) && isIntentStatus(to)).toBe(true);
    }
    const keys = INTENT_TRANSITIONS.map(([f, t]) => `${f}>${t}`);
    expect(new Set(keys).size).toBe(keys.length);
  });

  it("has exactly these final statuses", () => {
    // settled is not final since ADR 0010: a refund above the captures, or a
    // second capture, sends it to a person.
    expect([...FINAL_STATUSES].sort()).toEqual(
      ["blocked", "expired", "failed", "rejected", "voided"].sort(),
    );
  });

  it("reaches every status from submitted", () => {
    const seen = new Set<string>(["submitted"]);
    let grew = true;
    while (grew) {
      grew = false;
      for (const [from, to] of INTENT_TRANSITIONS) {
        if (seen.has(from) && !seen.has(to)) {
          seen.add(to);
          grew = true;
        }
      }
    }
    expect([...seen].sort()).toEqual([...INTENT_STATUSES].sort());
  });

  it.each([
    ["submitted", "approved"],
    ["blocked", "approved"],
    ["settled", "voided"],
    ["awaiting_approval", "funding"],
    ["sending", "sending"],
  ] as const)("refuses %s -> %s", (from, to) => {
    expect(canTransition(from, to)).toBe(false);
  });

  it.each([
    ["approve", "approved"],
    ["review", "awaiting_approval"],
    ["block", "blocked"],
  ] as const)("maps a decision of %s to %s, through evaluating", (outcome, status) => {
    expect(statusForOutcome(outcome)).toBe(status);
    expect(decisionPath(outcome)).toEqual(["submitted", "evaluating", status]);
  });

  it("counts committed money, never a blocked, pending or failed intent", () => {
    for (const s of ["blocked", "awaiting_approval", "rejected", "expired", "failed", "voided"]) {
      expect(COMMITTED_STATUSES).not.toContain(s);
    }
  });
});
