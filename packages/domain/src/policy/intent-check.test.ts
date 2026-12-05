import { describe, expect, it } from "vitest";
import {
  INTENT_RESULTS,
  SKIPPED_INTENT_CHECK,
  failedIntentCheck,
  intentMatchCheck,
  intentOutcome,
  isIntentVerdict,
  type IntentResult,
} from "./intent-check";

describe("intentOutcome", () => {
  it.each<[IntentResult, string]>([
    ["consistent", "approve"],
    ["unclear", "review"],
    ["inconsistent", "block"],
    ["timeout", "review"],
    ["error", "review"],
    ["refused", "review"],
    ["invalid", "review"],
    ["skipped", "approve"],
  ])("%s gives %s", (result, outcome) => {
    expect(intentOutcome(result)).toBe(outcome);
  });

  it("covers every result", () => {
    for (const r of INTENT_RESULTS)
      expect(["approve", "review", "block"]).toContain(intentOutcome(r));
  });
});

describe("intentMatchCheck", () => {
  it("a consistent answer passes and keeps Claude's reason as data", () => {
    const c = intentMatchCheck({
      result: "consistent",
      reason: "Hosting fits.",
      model: "claude-haiku-5-5",
      cached: true,
    });
    expect(c).toMatchObject({ rule: "intent_match", outcome: "pass", code: null });
    expect(c.details).toEqual({
      result: "consistent",
      reason: "Hosting fits.",
      model: "claude-haiku-5-5",
      cached: true,
    });
  });

  it("a timeout is review with its own code", () => {
    const c = intentMatchCheck(failedIntentCheck("timeout", "claude-haiku-5-5"));
    expect(c).toMatchObject({ outcome: "review", code: "intent_timeout" });
  });

  it("inconsistent is block", () => {
    const c = intentMatchCheck({ result: "inconsistent", reason: "x", model: "m", cached: false });
    expect(c).toMatchObject({ outcome: "block", code: "intent_inconsistent" });
  });

  it("skipped passes and says why", () => {
    const c = intentMatchCheck(SKIPPED_INTENT_CHECK);
    expect(c.outcome).toBe("pass");
    expect(c.message).toMatch(/already block/);
  });
});

it("isIntentVerdict accepts only the three verdicts", () => {
  expect(isIntentVerdict("consistent")).toBe(true);
  expect(isIntentVerdict("timeout")).toBe(false);
  expect(isIntentVerdict("CONSISTENT")).toBe(false);
  expect(isIntentVerdict(1)).toBe(false);
});
