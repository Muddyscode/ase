/**
 * The decision merge (ADR 0007, section 2.2).
 *
 * outcome = strictest(hard rules, intent check, anomaly checks, fx_rate)
 *
 * Because the hard rules' outcome is one of the inputs to `strictest`, the
 * result can never be looser than the hard rules, whatever Claude says.
 * merge.test.ts proves that for every combination.
 */
import { ANOMALY_CHECKS, type AnomalyCheck, type AnomalyResult } from "./anomaly";
import {
  HARD_RULES,
  InvalidPolicyInputError,
  type CheckResult,
  type HardRuleDecision,
} from "./hard-rules";
import {
  intentMatchCheck,
  intentOutcome,
  type IntentCheck,
  type IntentMatchCheck,
} from "./intent-check";
import { fxOutcome, type FxRateCheck } from "./fx-check";
import { strictest, type Outcome } from "./outcome";

/**
 * The thirteen checks of every decision, always in this order. Decisions
 * stored before Unit 7 have the first twelve (ADR 0008, A15).
 */
export const DECISION_CHECKS = [
  ...HARD_RULES,
  "intent_match",
  ...ANOMALY_CHECKS,
  "fx_rate",
] as const;
export type DecisionCheckName = (typeof DECISION_CHECKS)[number];

export type DecisionCheck = CheckResult | IntentMatchCheck | AnomalyCheck | FxRateCheck;

export interface Decision {
  readonly outcome: Outcome;
  /** All thirteen checks, in DECISION_CHECKS order. */
  readonly checks: readonly DecisionCheck[];
}

export function mergeDecision(
  hard: HardRuleDecision,
  intent: IntentCheck,
  anomaly: AnomalyResult,
  fx: FxRateCheck,
): Decision {
  if (hard.outcome !== "block" && intent.result === "skipped") {
    // Skipping is only safe when the hard rules already block (A1).
    throw new InvalidPolicyInputError("the intent check may be skipped only on a hard block");
  }
  if (hard.outcome !== "block" && fx.details["checked"] === false) {
    throw new InvalidPolicyInputError("the FX check may be skipped only on a hard block");
  }
  const checks: readonly DecisionCheck[] = Object.freeze([
    ...hard.checks,
    intentMatchCheck(intent),
    ...anomaly.checks,
    fx,
  ]);
  if (
    checks.some((c, i) => c.rule !== DECISION_CHECKS[i]) ||
    checks.length !== DECISION_CHECKS.length
  ) {
    throw new InvalidPolicyInputError("checks are missing or out of order");
  }
  return Object.freeze({
    outcome: strictest(hard.outcome, intentOutcome(intent.result), anomaly.outcome, fxOutcome(fx)),
    checks,
  });
}

/**
 * A later FX check on an existing decision (ADR 0008, 2.7): the `fx_rate`
 * entry is replaced (or added, for a decision stored before Unit 7) and the
 * outcome can only stay the same or become stricter.
 */
export function withFxCheck(decision: Decision, fx: FxRateCheck): Decision {
  const others = decision.checks.filter((c) => c.rule !== "fx_rate");
  return Object.freeze({
    outcome: strictest(decision.outcome, fxOutcome(fx)),
    checks: Object.freeze([...others, fx]),
  });
}
