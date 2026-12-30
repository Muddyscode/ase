/**
 * The intent check (ADR 0007, section 2.2): Claude reads the agent's task and
 * reason against the mandate's purpose. This file only says what its answer
 * means. Asking is the job of the IntentChecker port in `application`.
 *
 * The mapping can only add strictness: no result here can turn review or
 * block into approve, because mergeDecision takes the strictest outcome.
 *
 * One exception, agreed on 29 December (unit 68): a payment someone already
 * authorised is not held back when Claude can't be asked at all. See
 * `NO_ANSWER` below. An answer Claude did give always counts.
 */
import type { CheckDetails, CheckOutcome } from "./hard-rules";
import type { Outcome } from "./outcome";

/** What Claude can answer when it answers properly. */
export const INTENT_VERDICTS = ["consistent", "unclear", "inconsistent"] as const;
export type IntentVerdict = (typeof INTENT_VERDICTS)[number];

/** Every way the check can end. Only verdicts are real answers. */
export const INTENT_RESULTS = [
  ...INTENT_VERDICTS,
  "timeout",
  "error",
  "refused",
  "invalid",
  "paused",
  "skipped",
] as const;
export type IntentResult = (typeof INTENT_RESULTS)[number];

export const MAX_INTENT_REASON_LENGTH = 200;

export interface IntentCheck {
  readonly result: IntentResult;
  /** Claude's short reason; null unless the result is a verdict. Untrusted text. */
  readonly reason: string | null;
  /** The model that answered, or null if none did. */
  readonly model: string | null;
  /** True when the answer came from the 24-hour cache. */
  readonly cached: boolean;
}

export function isIntentVerdict(value: unknown): value is IntentVerdict {
  return typeof value === "string" && (INTENT_VERDICTS as readonly string[]).includes(value);
}

/** Not asked: the hard rules already block. */
export const SKIPPED_INTENT_CHECK: IntentCheck = Object.freeze({
  result: "skipped",
  reason: null,
  model: null,
  cached: false,
});

/**
 * An answer we did not get (timeout, error, refusal, unreadable), or did not
 * ask for because sandbox checks are paused (ADR 0015, rule 15). Always review.
 */
export function failedIntentCheck(
  result: "timeout" | "error" | "refused" | "invalid" | "paused",
  model: string | null,
): IntentCheck {
  return Object.freeze({ result, reason: null, model, cached: false });
}

/**
 * consistent: approve. unclear: review. inconsistent: block. Anything we
 * could not read: review (a timeout never approves). skipped: approve, which
 * is safe only because skipping happens when the hard rules already block.
 */
export function intentOutcome(result: IntentResult): Outcome {
  switch (result) {
    case "consistent":
    case "skipped":
      return "approve";
    case "inconsistent":
      return "block";
    case "unclear":
    case "timeout":
    case "error":
    case "refused":
    case "invalid":
    case "paused":
      return "review";
  }
}

/**
 * Claude could not be asked, or did not answer in time. Not in the list:
 * `refused` and `invalid`, where something did come back and a person should
 * see why.
 */
export const NO_ANSWER: ReadonlySet<IntentResult> = new Set(["timeout", "error", "paused"]);

export type IntentCheckCode =
  /** No answer from Claude, on a payment a person already authorised. The check passes. */
  | "covered_by_authority"
  | "intent_unclear"
  | "intent_inconsistent"
  | "intent_timeout"
  | "intent_error"
  | "intent_refused"
  | "intent_invalid"
  | "intent_paused";

const MESSAGES: Readonly<Record<IntentResult, string>> = {
  consistent: "The stated task fits the mandate's purpose.",
  unclear: "It is not clear the stated task fits the mandate's purpose, so a person decides.",
  inconsistent: "The stated task does not fit the mandate's purpose.",
  timeout: "The purpose check took too long, so a person decides.",
  error: "The purpose check could not run, so a person decides.",
  refused: "The purpose check declined to answer, so a person decides.",
  invalid: "The purpose check gave an answer we could not read, so a person decides.",
  paused:
    "The purpose check is paused for sandboxes (monthly limit reached or switched off), so a person decides.",
  skipped: "Not checked: the hard rules already block this payment.",
};

export interface IntentMatchCheck {
  readonly rule: "intent_match";
  readonly outcome: CheckOutcome;
  readonly code: IntentCheckCode | null;
  readonly message: string;
  readonly details: CheckDetails;
}

const toCheckOutcome = (o: Outcome): CheckOutcome => (o === "approve" ? "pass" : o);

const COVERED_MESSAGE =
  "The purpose check could not run. A person already authorised this payment, so it does not wait for it.";

/**
 * The `intent_match` entry of a decision's checks list. `authorised`: a
 * person authorised this very payment ahead of time, so an answer that never
 * came does not hold it.
 */
export function intentMatchCheck(check: IntentCheck, authorised = false): IntentMatchCheck {
  if (authorised && NO_ANSWER.has(check.result)) {
    return Object.freeze({
      rule: "intent_match",
      outcome: "pass",
      code: "covered_by_authority",
      message: COVERED_MESSAGE,
      details: Object.freeze({
        result: check.result,
        reason: check.reason,
        model: check.model,
        cached: check.cached,
      }),
    });
  }
  const outcome = toCheckOutcome(intentOutcome(check.result));
  const code: IntentCheckCode | null =
    check.result === "consistent" || check.result === "skipped" ? null : `intent_${check.result}`;
  return Object.freeze({
    rule: "intent_match",
    outcome,
    code,
    message: MESSAGES[check.result],
    details: Object.freeze({
      result: check.result,
      reason: check.reason,
      model: check.model,
      cached: check.cached,
    }),
  });
}
