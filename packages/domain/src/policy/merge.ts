/**
 * The decision merge (ADR 0007, section 2.2).
 *
 * outcome = strictest(hard rules, intent check, anomaly checks)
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
import { strictest, type Outcome } from "./outcome";

/** The twelve checks of every decision, always in this order. */
export const DECISION_CHECKS = [...HARD_RULES, "intent_match", ...ANOMALY_CHECKS] as const;
export type DecisionCheckName = (typeof DECISION_CHECKS)[number];

export type DecisionCheck = CheckResult | IntentMatchCheck | AnomalyCheck;

export interface Decision {
  readonly outcome: Outcome;
  /** All twelve checks, in DECISION_CHECKS order. */
  readonly checks: readonly DecisionCheck[];
}

export function mergeDecision(
  hard: HardRuleDecision,
  intent: IntentCheck,
  anomaly: AnomalyResult,
): Decision {
  if (hard.outcome !== "block" && intent.result === "skipped") {
    // Skipping is only safe when the hard rules already block (A1).
    throw new InvalidPolicyInputError("the intent check may be skipped only on a hard block");
  }
  const checks: readonly DecisionCheck[] = Object.freeze([
    ...hard.checks,
    intentMatchCheck(intent),
    ...anomaly.checks,
  ]);
  if (
    checks.some((c, i) => c.rule !== DECISION_CHECKS[i]) ||
    checks.length !== DECISION_CHECKS.length
  ) {
    throw new InvalidPolicyInputError("checks are missing or out of order");
  }
  return Object.freeze({
    outcome: strictest(hard.outcome, intentOutcome(intent.result), anomaly.outcome),
    checks,
  });
}
