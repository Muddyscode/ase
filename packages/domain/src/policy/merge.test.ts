/**
 * Unit 6 is done when the LLM can't loosen a decision. These tests prove it
 * for every hard outcome, every intent result and every anomaly result.
 */
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { usd } from "../test-support/fixtures";
import { evaluateAnomalies, skippedAnomalies, type AnomalyResult } from "./anomaly";
import {
  HARD_RULES,
  InvalidPolicyInputError,
  type CheckOutcome,
  type CheckResult,
  type HardRuleDecision,
} from "./hard-rules";
import { INTENT_RESULTS, SKIPPED_INTENT_CHECK, type IntentCheck } from "./intent-check";
import { DECISION_CHECKS, mergeDecision } from "./merge";
import { atLeastAsStrict, strictest, type Outcome } from "./outcome";

const asOutcome = (c: CheckOutcome): Outcome => (c === "pass" ? "approve" : c);

const checkOutcome = fc.constantFrom<CheckOutcome>("pass", "review", "block");

/** Any well-formed hard-rule decision: eight checks, outcome their strictest. */
const hardDecision: fc.Arbitrary<HardRuleDecision> = fc
  .tuple(...HARD_RULES.map(() => checkOutcome))
  .map((outcomes) => {
    const checks: CheckResult[] = outcomes.map((o, i) => ({
      rule: HARD_RULES[i]!,
      outcome: o,
      code: o === "pass" ? null : "over_period_budget",
      message: "m",
      details: {},
    }));
    return { outcome: strictest(...outcomes.map(asOutcome)), checks };
  });

const intentCheck: fc.Arbitrary<IntentCheck> = fc.record({
  result: fc.constantFrom(...INTENT_RESULTS),
  reason: fc.option(fc.string({ maxLength: 200 })),
  model: fc.option(fc.constant("claude-haiku-5-5")),
  cached: fc.boolean(),
});

const anomaly: fc.Arbitrary<AnomalyResult> = fc
  .record({
    amount: fc.bigInt({ min: 1n, max: 100_000n }),
    prior: fc.array(fc.bigInt({ min: 1n, max: 100_000n }), { maxLength: 10 }),
    dup: fc.nat(2),
  })
  .map(({ amount, prior, dup }) =>
    evaluateAnomalies({
      amount: usd(amount),
      priorAmounts: prior.map(usd),
      duplicatesInWindow: dup,
    }),
  );

const allPass: HardRuleDecision = {
  outcome: "approve",
  checks: HARD_RULES.map((rule) => ({
    rule,
    outcome: "pass",
    code: null,
    message: "",
    details: {},
  })),
};

/** Skipping is legal only on a hard block, so pair them that way. */
const legalInputs = fc
  .tuple(hardDecision, intentCheck, anomaly)
  .map(([hard, intent, anom]) =>
    intent.result === "skipped" && hard.outcome !== "block"
      ? ([hard, { ...intent, result: "timeout" as const }, anom] as const)
      : ([hard, intent, anom] as const),
  );

describe("mergeDecision (the done-when)", () => {
  it("is never looser than the hard rules, whatever the intent check and anomalies say", () => {
    fc.assert(
      fc.property(legalInputs, ([hard, intent, anom]) => {
        const merged = mergeDecision(hard, intent, anom);
        expect(atLeastAsStrict(merged.outcome, hard.outcome)).toBe(true);
      }),
      { numRuns: 2_000 },
    );
  });

  it("a hard block stays a block, for every intent result", () => {
    fc.assert(
      fc.property(hardDecision, intentCheck, anomaly, (hard, intent, anom) => {
        fc.pre(hard.outcome === "block");
        expect(mergeDecision(hard, intent, anom).outcome).toBe("block");
      }),
    );
  });

  it("a hard review is never approved, for every intent result", () => {
    fc.assert(
      fc.property(legalInputs, ([hard, intent, anom]) => {
        fc.pre(hard.outcome === "review");
        expect(mergeDecision(hard, intent, anom).outcome).not.toBe("approve");
      }),
    );
  });

  it("the outcome is exactly the strictest of the twelve checks, which are all present in order", () => {
    fc.assert(
      fc.property(legalInputs, ([hard, intent, anom]) => {
        const merged = mergeDecision(hard, intent, anom);
        expect(merged.checks.map((c) => c.rule)).toEqual(DECISION_CHECKS);
        expect(merged.outcome).toBe(strictest(...merged.checks.map((c) => asOutcome(c.outcome))));
      }),
    );
  });

  it("only a consistent answer with clean anomalies keeps an approval", () => {
    fc.assert(
      fc.property(intentCheck, (intent) => {
        fc.pre(intent.result !== "skipped");
        const hard = allPass;
        const clean = evaluateAnomalies({
          amount: usd(100n),
          priorAmounts: [usd(100n), usd(100n), usd(100n)],
          duplicatesInWindow: 0,
        });
        const merged = mergeDecision(hard, intent, clean);
        expect(merged.outcome === "approve").toBe(intent.result === "consistent");
      }),
    );
  });

  it("refuses a skipped intent check unless the hard rules block", () => {
    expect(() => mergeDecision(allPass, SKIPPED_INTENT_CHECK, skippedAnomalies())).toThrow(
      InvalidPolicyInputError,
    );
  });

  it("refuses a hard decision with missing checks", () => {
    expect(() =>
      mergeDecision({ outcome: "block", checks: [] }, SKIPPED_INTENT_CHECK, skippedAnomalies()),
    ).toThrow(InvalidPolicyInputError);
  });
});
