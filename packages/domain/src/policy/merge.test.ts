/**
 * Unit 6 is done when the LLM can't loosen a decision. These tests prove it
 * for every hard outcome, every intent result, every anomaly result and,
 * since Unit 7, every FX check.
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
import {
  INTENT_RESULTS,
  NO_ANSWER,
  SKIPPED_INTENT_CHECK,
  failedIntentCheck,
  type IntentCheck,
} from "./intent-check";
import { fxRateCheck, type FxRateCheck } from "./fx-check";
import { quoteFor } from "../fx/fx";
import { instant } from "../time/instant";
import { DECISION_CHECKS, mergeDecision, withFxCheck } from "./merge";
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

const NOW = instant(1_800_000_000_000);
const QUOTE = quoteFor(
  usd(2_000n),
  { rateMicro: 160_000_000_000n, asOf: NOW, source: "mock" },
  NOW,
);
const SKIPPED_FX = fxRateCheck({ kind: "skipped" });
const PASS_FX = fxRateCheck({ kind: "quoted", quote: QUOTE });

const fxCheck: fc.Arbitrary<FxRateCheck> = fc.constantFrom(
  fxRateCheck({ kind: "not_needed" }),
  SKIPPED_FX,
  PASS_FX,
  fxRateCheck({ kind: "unavailable", reason: "timeout" }),
  fxRateCheck({
    kind: "moved",
    referenceRateMicro: 150_000_000_000n,
    quote: QUOTE,
    toleranceBps: 200,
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
  .tuple(hardDecision, intentCheck, anomaly, fxCheck)
  .map(([hard, intent, anom, fx]) => {
    if (hard.outcome === "block") return [hard, intent, anom, fx] as const;
    const i = intent.result === "skipped" ? { ...intent, result: "timeout" as const } : intent;
    const f = fx === SKIPPED_FX ? PASS_FX : fx;
    return [hard, i, anom, f] as const;
  });

describe("mergeDecision (the done-when)", () => {
  it("is never looser than the hard rules, whatever the intent, anomaly and FX checks say", () => {
    fc.assert(
      fc.property(legalInputs, ([hard, intent, anom, fx]) => {
        const merged = mergeDecision(hard, intent, anom, fx);
        expect(atLeastAsStrict(merged.outcome, hard.outcome)).toBe(true);
      }),
      { numRuns: 2_000 },
    );
  });

  it("a hard block stays a block, for every intent result", () => {
    fc.assert(
      fc.property(hardDecision, intentCheck, anomaly, fxCheck, (hard, intent, anom, fx) => {
        fc.pre(hard.outcome === "block");
        expect(mergeDecision(hard, intent, anom, fx).outcome).toBe("block");
      }),
    );
  });

  it("a hard review is never approved, for every intent result", () => {
    fc.assert(
      fc.property(legalInputs, ([hard, intent, anom, fx]) => {
        fc.pre(hard.outcome === "review");
        expect(mergeDecision(hard, intent, anom, fx).outcome).not.toBe("approve");
      }),
    );
  });

  it("the outcome is exactly the strictest of the thirteen checks, which are all present in order", () => {
    fc.assert(
      fc.property(legalInputs, ([hard, intent, anom, fx]) => {
        const merged = mergeDecision(hard, intent, anom, fx);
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
        const merged = mergeDecision(hard, intent, clean, PASS_FX);
        expect(merged.outcome === "approve").toBe(intent.result === "consistent");
      }),
    );
  });

  it("refuses a skipped intent check unless the hard rules block", () => {
    expect(() => mergeDecision(allPass, SKIPPED_INTENT_CHECK, skippedAnomalies(), PASS_FX)).toThrow(
      InvalidPolicyInputError,
    );
  });

  it("refuses a skipped FX check unless the hard rules block", () => {
    const consistent: IntentCheck = {
      result: "consistent",
      reason: "r",
      model: "m",
      cached: false,
    };
    const clean = evaluateAnomalies({
      amount: usd(100n),
      priorAmounts: [usd(100n), usd(100n), usd(100n)],
      duplicatesInWindow: 0,
    });
    expect(() => mergeDecision(allPass, consistent, clean, SKIPPED_FX)).toThrow(
      InvalidPolicyInputError,
    );
  });

  it("an FX review turns an otherwise clean approval into review", () => {
    const consistent: IntentCheck = {
      result: "consistent",
      reason: "r",
      model: "m",
      cached: false,
    };
    const clean = evaluateAnomalies({
      amount: usd(100n),
      priorAmounts: [usd(100n), usd(100n), usd(100n)],
      duplicatesInWindow: 0,
    });
    expect(mergeDecision(allPass, consistent, clean, PASS_FX).outcome).toBe("approve");
    const unavailable = fxRateCheck({ kind: "unavailable", reason: "error" });
    expect(mergeDecision(allPass, consistent, clean, unavailable).outcome).toBe("review");
  });

  it("refuses a hard decision with missing checks", () => {
    expect(() =>
      mergeDecision(
        { outcome: "block", checks: [] },
        SKIPPED_INTENT_CHECK,
        skippedAnomalies(),
        SKIPPED_FX,
      ),
    ).toThrow(InvalidPolicyInputError);
  });
});

describe("withFxCheck (re-quoting, ADR 0008 2.7)", () => {
  it("never loosens a decision and always ends with one fx_rate check", () => {
    fc.assert(
      fc.property(legalInputs, fxCheck, ([hard, intent, anom, fx], later) => {
        const merged = mergeDecision(hard, intent, anom, fx);
        const again = withFxCheck(merged, later);
        expect(atLeastAsStrict(again.outcome, merged.outcome)).toBe(true);
        expect(again.checks.map((c) => c.rule)).toEqual(DECISION_CHECKS);
      }),
      { numRuns: 500 },
    );
  });

  it("adds the check to a twelve-check decision stored before Unit 7", () => {
    const old = { outcome: "review" as const, checks: allPass.checks };
    const again = withFxCheck(old, PASS_FX);
    expect(again.checks.at(-1)?.rule).toBe("fx_rate");
    expect(again.outcome).toBe("review");
  });
});

describe("a payment a person already authorised (unit 68, rule 1)", () => {
  const quiet = evaluateAnomalies({
    amount: usd(100n),
    priorAmounts: [usd(100n), usd(100n), usd(100n)],
    duplicatesInWindow: 0,
  });

  it("is paid when Claude can't answer, and says so", () => {
    for (const result of ["timeout", "error", "paused"] as const) {
      const check = failedIntentCheck(result, null);
      expect(mergeDecision(allPass, check, quiet, PASS_FX).outcome).toBe("review");
      const d = mergeDecision(allPass, check, quiet, PASS_FX, true);
      expect(d.outcome).toBe("approve");
      expect(d.checks.find((c) => c.rule === "intent_match")).toMatchObject({
        outcome: "pass",
        code: "covered_by_authority",
        details: { result },
      });
    }
  });

  it("an answer Claude did give counts exactly as before", () => {
    fc.assert(
      fc.property(legalInputs, ([hard, intent, anom, fx]) => {
        fc.pre(!NO_ANSWER.has(intent.result));
        expect(mergeDecision(hard, intent, anom, fx, true)).toEqual(
          mergeDecision(hard, intent, anom, fx),
        );
      }),
    );
  });

  it("is still never looser than the hard rules, the anomaly checks or the FX check", () => {
    fc.assert(
      fc.property(legalInputs, ([hard, intent, anom, fx]) => {
        const d = mergeDecision(hard, intent, anom, fx, true);
        expect(atLeastAsStrict(d.outcome, strictest(hard.outcome, anom.outcome))).toBe(true);
        expect(d.outcome).toBe(strictest(...d.checks.map((c) => asOutcome(c.outcome))));
      }),
    );
  });
});
