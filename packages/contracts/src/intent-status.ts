// Every state a spend intent can be in (ADR 0006). Imports nothing.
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
