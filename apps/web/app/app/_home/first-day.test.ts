import { describe, expect, it } from "vitest";
import { firstDaySteps, nextStep, progress, type FirstDayFacts } from "./first-day";

const empty: FirstDayFacts = {
  role: "owner",
  audience: "founder",
  liveKeys: 0,
  payees: 0,
  savedLimits: 0,
  members: 1,
  invitations: 0,
};

describe("first day steps (screen 63)", () => {
  it("gives an owner four steps in the order a first payment needs them", () => {
    const steps = firstDaySteps(empty);
    expect(steps.map((s) => s.id)).toEqual(["key", "payees", "limits", "team"]);
    expect(steps.every((s) => !s.done)).toBe(true);
    expect(progress(steps)).toEqual({ done: 0, of: 4 });
    expect(nextStep(steps)?.id).toBe("key");
  });

  it("ticks each step from what is already in the workspace", () => {
    const steps = firstDaySteps({ ...empty, liveKeys: 1, payees: 2, savedLimits: 1 });
    expect(steps.filter((s) => s.done).map((s) => s.id)).toEqual(["key", "payees", "limits"]);
    expect(nextStep(steps)?.id).toBe("team");
  });

  it("counts an invitation not yet taken as the team step done", () => {
    const steps = firstDaySteps({ ...empty, invitations: 1 });
    expect(steps.find((s) => s.id === "team")?.done).toBe(true);
  });

  it("makes the team step optional for a household, and leaves it out of the count", () => {
    const steps = firstDaySteps({
      ...empty,
      audience: "household",
      liveKeys: 1,
      payees: 1,
      savedLimits: 1,
    });
    expect(steps.find((s) => s.id === "team")?.optional).toBe(true);
    expect(progress(steps)).toEqual({ done: 3, of: 3 });
    // Everything needed is done, so the optional one is what is left to point at.
    expect(nextStep(steps)?.id).toBe("team");
  });

  it("gives a payer only the payee step, and others none", () => {
    expect(firstDaySteps({ ...empty, role: "payer" }).map((s) => s.id)).toEqual(["payees"]);
    expect(firstDaySteps({ ...empty, role: "approver" })).toEqual([]);
    expect(firstDaySteps({ ...empty, role: "finance_viewer" })).toEqual([]);
  });

  it("leaves out a step whose facts could not be read, rather than call it not done", () => {
    const steps = firstDaySteps({ ...empty, liveKeys: null, invitations: null });
    expect(steps.map((s) => s.id)).toEqual(["payees", "limits"]);
  });

  it("has no next step once everything is done", () => {
    const steps = firstDaySteps({ ...empty, liveKeys: 1, payees: 1, savedLimits: 1, members: 2 });
    expect(nextStep(steps)).toBeNull();
    expect(progress(steps)).toEqual({ done: 4, of: 4 });
  });
});
