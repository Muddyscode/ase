import { describe, expect, it } from "vitest";
import { instant } from "../time/instant";
import { withFxCheck, type Decision, type DecisionCheck } from "./merge";
import { fxRateCheck } from "./fx-check";
import { withPause } from "./pause-check";
import type { Outcome } from "./outcome";

const check = (rule: string, outcome: "pass" | "review" | "block" = "pass") =>
  ({ rule, outcome, code: null, message: rule, details: {} }) as unknown as DecisionCheck;

const decision = (outcome: Outcome, rules: string[] = ["agent_active", "fx_rate"]): Decision => ({
  outcome,
  checks: rules.map((r) => check(r)),
});

describe("withPause", () => {
  it("leaves a decision alone when the workspace is running", () => {
    const d = decision("approve");
    expect(withPause(d, null)).toBe(d);
  });

  it("turns an approval into a review, never anything looser", () => {
    const outcomes: Outcome[] = ["approve", "review", "block"];
    const after = outcomes.map((o) => withPause(decision(o), { pausedUntil: null }).outcome);
    expect(after).toEqual(["review", "review", "block"]);
  });

  it("adds one workspace_paused check, last, saying until when", () => {
    const until = instant(Date.UTC(2026, 11, 17, 8, 0, 0));
    const once = withPause(decision("approve"), { pausedUntil: until });
    const twice = withPause(once, { pausedUntil: null });
    expect(once.checks.map((c) => c.rule)).toEqual(["agent_active", "fx_rate", "workspace_paused"]);
    expect(once.checks[2]).toMatchObject({
      outcome: "review",
      code: "workspace_paused",
      details: { paused_until: "2026-12-17T08:00:00.000Z" },
    });
    expect(twice.checks.filter((c) => c.rule === "workspace_paused")).toHaveLength(1);
    expect(twice.checks[2]?.details).toEqual({ paused_until: null });
  });
});

describe("withFxCheck after a pause", () => {
  const unavailable = fxRateCheck({ kind: "unavailable", reason: "timeout" });

  it("replaces fx_rate where it stands, so workspace_paused stays last", () => {
    const paused = withPause(decision("approve"), { pausedUntil: null });
    const after = withFxCheck(paused, unavailable);
    expect(after.checks.map((c) => c.rule)).toEqual([
      "agent_active",
      "fx_rate",
      "workspace_paused",
    ]);
    expect(after.checks[1]).toBe(unavailable);
  });

  it("adds fx_rate before workspace_paused on a decision that had none", () => {
    const paused = withPause(decision("approve", ["agent_active"]), { pausedUntil: null });
    const after = withFxCheck(paused, unavailable);
    expect(after.checks.map((c) => c.rule)).toEqual([
      "agent_active",
      "fx_rate",
      "workspace_paused",
    ]);
  });
});
