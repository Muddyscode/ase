/**
 * Anomaly checks (ADR 0007, section 2.3; blueprint section 3).
 *
 * Pure rules over figures the use case reads in the decision transaction.
 * Each check can only pass or ask for review, never block: an unusual
 * payment is a reason for a person to look, not proof of a problem.
 */
import { InvalidPolicyInputError, type CheckDetails, type CheckOutcome } from "./hard-rules";
import { toDecimalString } from "../money/decimal";
import type { Money } from "../money/money";
import { strictest, type Outcome } from "./outcome";

export const ANOMALY_CHECKS = [
  "anomaly_amount",
  "anomaly_duplicate",
  "anomaly_first_payee",
] as const;
export type AnomalyCheckName = (typeof ANOMALY_CHECKS)[number];

/** Judge the amount only once there are this many earlier payments. */
export const MIN_PAYMENTS_FOR_MEDIAN = 3;
/** Review above this multiple of the median. */
export const MEDIAN_MULTIPLE = 2n;
/** The same target and amount inside this many minutes looks like a duplicate. */
export const DUPLICATE_WINDOW_MINUTES = 10;
/** The median is taken over at most this many of the latest payments. */
export const MEDIAN_SAMPLE_SIZE = 50;

export type AnomalyCode = "amount_unusual" | "possible_duplicate" | "first_payment_to_target";

export interface AnomalyCheck {
  readonly rule: AnomalyCheckName;
  readonly outcome: CheckOutcome;
  readonly code: AnomalyCode | null;
  readonly message: string;
  readonly details: CheckDetails;
}

export interface AnomalyResult {
  readonly outcome: Outcome;
  /** All three checks, in ANOMALY_CHECKS order. */
  readonly checks: readonly AnomalyCheck[];
}

export interface AnomalyInput {
  readonly amount: Money;
  /**
   * This agent's earlier committed payments to the same merchant or payee,
   * in the same currency, newest first, at most MEDIAN_SAMPLE_SIZE.
   * Empty means this is the first.
   */
  readonly priorAmounts: readonly Money[];
  /**
   * Committed or awaiting-approval intents to the same target, for the same
   * amount, in the DUPLICATE_WINDOW_MINUTES before now (this one excluded).
   */
  readonly duplicatesInWindow: number;
  /**
   * A person already approved paying this target, for a repeating payment
   * (repeating rule 3): that answers "a person decides the first time".
   * The amount and duplicate checks still apply.
   */
  readonly approvedAtSetup?: boolean;
  /**
   * An owner allowed this one payment above its approved amount (unit 68,
   * rule 3). They said yes to this very amount, so its size is no surprise.
   */
  readonly amountAllowed?: boolean;
}

const show = (m: Money): string => `${toDecimalString(m)} ${m.currency}`;

const check = (
  rule: AnomalyCheckName,
  code: AnomalyCode | null,
  message: string,
  details: CheckDetails,
): AnomalyCheck =>
  Object.freeze({
    rule,
    outcome: code === null ? "pass" : "review",
    code,
    message,
    details: Object.freeze(details),
  });

/**
 * Twice the median, exactly, in minor units. For an even count the median is
 * the mean of the two middle values, so twice it is their sum: no rounding.
 */
export function twiceMedianMinor(amounts: readonly bigint[]): bigint {
  if (amounts.length === 0) throw new InvalidPolicyInputError("median of no amounts");
  const sorted = [...amounts].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  const mid = sorted.length >> 1; // integer halving, no float
  const upper = sorted[mid] as bigint;
  return sorted.length % 2 === 1 ? MEDIAN_MULTIPLE * upper : (sorted[mid - 1] as bigint) + upper;
}

export function evaluateAnomalies(input: AnomalyInput): AnomalyResult {
  const { amount, priorAmounts, duplicatesInWindow } = input;
  if (!Number.isSafeInteger(duplicatesInWindow) || duplicatesInWindow < 0) {
    throw new InvalidPolicyInputError("duplicatesInWindow must be a whole number");
  }
  if (priorAmounts.length > MEDIAN_SAMPLE_SIZE) {
    throw new InvalidPolicyInputError(`at most ${MEDIAN_SAMPLE_SIZE} earlier amounts`);
  }
  for (const prior of priorAmounts) {
    if (prior.currency !== amount.currency) {
      throw new InvalidPolicyInputError("earlier amounts must be in the payment's currency");
    }
  }

  const count = priorAmounts.length;
  let amountCheck: AnomalyCheck;
  if (count < MIN_PAYMENTS_FOR_MEDIAN) {
    amountCheck = check(
      "anomaly_amount",
      null,
      `Too few earlier payments (${count}) to compare the amount with.`,
      { prior_payments: count },
    );
  } else {
    const twice = twiceMedianMinor(priorAmounts.map((m) => m.minor));
    const large = amount.minor > twice;
    const allowed = large && input.amountAllowed === true;
    const unusual = large && !allowed;
    amountCheck = check(
      "anomaly_amount",
      unusual ? "amount_unusual" : null,
      unusual
        ? `${show(amount)} is more than twice this agent's usual payment here, so a person decides.`
        : allowed
          ? `${show(amount)} is more than twice the usual payment here, and an owner allowed it.`
          : `${show(amount)} is in line with this agent's earlier payments here.`,
      { prior_payments: count, twice_median_minor: twice.toString() },
    );
  }

  const duplicate = duplicatesInWindow > 0;
  const duplicateCheck = check(
    "anomaly_duplicate",
    duplicate ? "possible_duplicate" : null,
    duplicate
      ? `The same amount to the same place was asked for in the last ${DUPLICATE_WINDOW_MINUTES} minutes, so a person decides.`
      : `No matching payment in the last ${DUPLICATE_WINDOW_MINUTES} minutes.`,
    { window_minutes: DUPLICATE_WINDOW_MINUTES, matches: duplicatesInWindow },
  );

  const first = count === 0;
  const setUp = input.approvedAtSetup === true;
  const firstCheck = check(
    "anomaly_first_payee",
    first && !setUp ? "first_payment_to_target" : null,
    !first
      ? "This agent has paid here before."
      : setUp
        ? "A person approved paying here when the repeating payment was set up."
        : "This agent has never paid here before, so a person decides the first time.",
    setUp ? { first_payment: first, approved_at_setup: true } : { first_payment: first },
  );

  const checks = Object.freeze([amountCheck, duplicateCheck, firstCheck]);
  return Object.freeze({
    outcome: strictest(...checks.map((c) => (c.outcome === "pass" ? "approve" : c.outcome))),
    checks,
  });
}

/** Not checked: the hard rules already block. */
export function skippedAnomalies(): AnomalyResult {
  const message = "Not checked: the hard rules already block this payment.";
  return Object.freeze({
    outcome: "approve",
    checks: Object.freeze(
      ANOMALY_CHECKS.map((rule) => check(rule, null, message, { checked: false })),
    ),
  });
}
