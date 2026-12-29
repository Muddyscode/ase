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
import type { NeedsPersonCheck } from "./person-check";
import type { WorkspacePausedCheck } from "./pause-check";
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

/**
 * The thirteen, plus `needs_person` when rule 13 applies (person-check.ts)
 * and `workspace_paused` last while a workspace is paused.
 */
export type DecisionCheck =
  | CheckResult
  | IntentMatchCheck
  | AnomalyCheck
  | FxRateCheck
  | NeedsPersonCheck
  | WorkspacePausedCheck;

export interface Decision {
  readonly outcome: Outcome;
  /**
   * All thirteen checks, in DECISION_CHECKS order, then `needs_person` if
   * rule 13 applies (see person-check.ts), then `workspace_paused` if the
   * workspace was paused (see pause-check.ts).
   */
  readonly checks: readonly DecisionCheck[];
}

export function mergeDecision(
  hard: HardRuleDecision,
  intent: IntentCheck,
  anomaly: AnomalyResult,
  fx: FxRateCheck,
  /** A person authorised this payment ahead of time (unit 68, rule 1). */
  authorised = false,
): Decision {
  if (hard.outcome !== "block" && intent.result === "skipped") {
    // Skipping is only safe when the hard rules already block (A1).
    throw new InvalidPolicyInputError("the intent check may be skipped only on a hard block");
  }
  if (hard.outcome !== "block" && fx.details["checked"] === false) {
    throw new InvalidPolicyInputError("the FX check may be skipped only on a hard block");
  }
  const intentMatch = intentMatchCheck(intent, authorised);
  const checks: readonly DecisionCheck[] = Object.freeze([
    ...hard.checks,
    intentMatch,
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
    outcome: strictest(
      hard.outcome,
      intentMatch.code === "covered_by_authority" ? "approve" : intentOutcome(intent.result),
      anomaly.outcome,
      fxOutcome(fx),
    ),
    checks,
  });
}

/**
 * A later FX check on an existing decision (ADR 0008, 2.7): the `fx_rate`
 * entry is replaced where it stands (or added after the twelve, for a
 * decision stored before Unit 7) and the outcome can only stay the same or
 * become stricter.
 */
export function withFxCheck(decision: Decision, fx: FxRateCheck): Decision {
  const at = decision.checks.findIndex((c) => c.rule === "fx_rate");
  const checks =
    at >= 0
      ? decision.checks.map((c, i) => (i === at ? fx : c))
      : insertBeforePause(decision.checks, fx);
  return Object.freeze({
    outcome: strictest(decision.outcome, fxOutcome(fx)),
    checks: Object.freeze(checks),
  });
}

/** Keep `workspace_paused` last, after anything added to an older decision. */
function insertBeforePause(
  checks: readonly DecisionCheck[],
  added: DecisionCheck,
): DecisionCheck[] {
  const paused = checks.findIndex((c) => c.rule === "workspace_paused");
  return paused < 0
    ? [...checks, added]
    : [...checks.slice(0, paused), added, ...checks.slice(paused)];
}
