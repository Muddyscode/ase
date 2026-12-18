/**
 * The spend-intent lifecycle (blueprint section 3, ADR 0004 section 2.8,
 * ADR 0006). The database holds the same moves in app.intent_transitions;
 * a test in apps/api checks the two lists are identical.
 */
import type { Outcome } from "../policy/outcome";

declare const brand: unique symbol;
export type IntentId = string & { readonly [brand]: "IntentId" };
export const IntentId = (value: string): IntentId => value as IntentId;

export const INTENT_STATUSES = [
  "submitted",
  "evaluating",
  "blocked",
  "awaiting_approval",
  "approved",
  "rejected",
  "expired",
  "funding",
  "card_issued",
  "sending",
  "confirming",
  "needs_attention",
  "settled",
  "failed",
  "voided",
] as const;
export type IntentStatus = (typeof INTENT_STATUSES)[number];

export function isIntentStatus(value: unknown): value is IntentStatus {
  return typeof value === "string" && (INTENT_STATUSES as readonly string[]).includes(value);
}

/** Every allowed move, as [from, to]. Nothing else is allowed. */
export const INTENT_TRANSITIONS: readonly (readonly [IntentStatus, IntentStatus])[] = [
  ["submitted", "evaluating"],
  ["evaluating", "blocked"],
  ["evaluating", "awaiting_approval"],
  ["evaluating", "approved"],
  ["awaiting_approval", "approved"],
  ["awaiting_approval", "rejected"],
  ["awaiting_approval", "expired"],
  ["approved", "funding"],
  ["funding", "card_issued"],
  ["funding", "sending"],
  ["funding", "settled"], // a recurring card's charge, captured
  ["funding", "voided"], // a recurring card's charge, never captured
  ["funding", "failed"],
  ["card_issued", "settled"],
  ["card_issued", "voided"],
  ["card_issued", "needs_attention"], // a capture over the card's dollars, or none 7 days after approval
  ["sending", "settled"],
  ["sending", "failed"],
  ["sending", "confirming"],
  ["confirming", "settled"],
  ["confirming", "failed"],
  ["confirming", "needs_attention"],
  ["settled", "needs_attention"], // refunds above the captures, or a second capture
  ["needs_attention", "settled"],
  ["needs_attention", "failed"],
];

const ALLOWED = new Set(INTENT_TRANSITIONS.map(([from, to]) => `${from}>${to}`));

export function canTransition(from: IntentStatus, to: IntentStatus): boolean {
  return ALLOWED.has(`${from}>${to}`);
}

/** Statuses with no way out. */
export const FINAL_STATUSES: readonly IntentStatus[] = INTENT_STATUSES.filter(
  (s) => !INTENT_TRANSITIONS.some(([from]) => from === s),
);

/**
 * Statuses whose amount counts against the period budget: money is
 * committed or spent (ADR 0006, A7). awaiting_approval does not count; the
 * budget is checked again when a person approves.
 */
export const COMMITTED_STATUSES: readonly IntentStatus[] = [
  "approved",
  "funding",
  "card_issued",
  "sending",
  "confirming",
  "needs_attention",
  "settled",
];

/**
 * Statuses that count against an API key's per-day limit (ADR 0018, 4.1):
 * approved or still waiting. Blocked, rejected, expired, failed and voided
 * payments moved no money and never will.
 */
export const KEY_DAY_STATUSES: readonly IntentStatus[] = [
  "submitted",
  "evaluating",
  "awaiting_approval",
  ...COMMITTED_STATUSES,
];

/** Where an intent goes once the engine has decided. */
export function statusForOutcome(outcome: Outcome): "approved" | "awaiting_approval" | "blocked" {
  switch (outcome) {
    case "approve":
      return "approved";
    case "review":
      return "awaiting_approval";
    case "block":
      return "blocked";
  }
}

/** The path a new intent walks inside SubmitSpendIntent, every step checked. */
export function decisionPath(outcome: Outcome): readonly IntentStatus[] {
  const path: IntentStatus[] = ["submitted", "evaluating", statusForOutcome(outcome)];
  for (let i = 1; i < path.length; i++) {
    const from = path[i - 1] as IntentStatus;
    const to = path[i] as IntentStatus;
    if (!canTransition(from, to)) throw new Error(`lifecycle has no move ${from} -> ${to}`);
  }
  return path;
}
