// Zod schemas for the wire format. Imports nothing internal.
import { z } from "zod";

export const healthResponse = z.object({ ok: z.literal(true) });
export type HealthResponse = z.infer<typeof healthResponse>;

// ---------------------------------------------------------------------------
// Spend intents (ADR 0006)
// ---------------------------------------------------------------------------

export const RAILS = ["card", "transfer", "bill"] as const;
export const CURRENCIES = ["NGN", "USD"] as const;

/**
 * Minor units as a string: "2000" is $20.00 or N20.00. JSON numbers lose
 * precision above 2^53, and money never passes through a float. Positive,
 * no leading zeros, at most 18 digits (always inside a signed 64-bit integer).
 */
export const minorUnits = z
  .string()
  .regex(/^[1-9][0-9]{0,17}$/, "a positive whole number of minor units, as a string");

export const amount = z.strictObject({
  minor: minorUnits,
  currency: z.enum(CURRENCIES),
});
export type WireAmount = z.infer<typeof amount>;

/** Words the agent writes: 1 to 1,000 characters, not only spaces. */
const words = z
  .string()
  .max(1000)
  .refine((s) => s.trim().length > 0, "must not be empty");

const common = {
  amount,
  task: words,
  reason: words,
};

export const submitIntentRequest = z.discriminatedUnion("rail", [
  z.strictObject({
    rail: z.literal("card"),
    merchant: z.string().min(1).max(253),
    ...common,
  }),
  z.strictObject({ rail: z.literal("transfer"), payeeId: z.uuid(), ...common }),
  z.strictObject({ rail: z.literal("bill"), payeeId: z.uuid(), ...common }),
]);
export type SubmitIntentRequest = z.infer<typeof submitIntentRequest>;

/** Printable ASCII, 1 to 255 characters. */
export const idempotencyKey = z.string().regex(/^[\x21-\x7e]{1,255}$/);

export const check = z.object({
  rule: z.string(),
  outcome: z.enum(["pass", "review", "block"]),
  code: z.string().nullable(),
  message: z.string(),
  details: z.record(z.string(), z.union([z.string(), z.number(), z.boolean(), z.null()])),
});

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

export const intentResponse = z.object({
  id: z.uuid(),
  status: z.enum(INTENT_STATUSES),
  rail: z.enum(RAILS),
  amount,
  merchant: z.string().nullable(),
  payeeId: z.uuid().nullable(),
  task: z.string(),
  reason: z.string(),
  decision: z.object({
    outcome: z.enum(["approve", "review", "block"]),
    checks: z.array(check),
  }),
  createdAt: z.iso.datetime(),
});
export type IntentResponse = z.infer<typeof intentResponse>;

// ---------------------------------------------------------------------------
// Errors: always { error: { code, message, details } } (blueprint section 5)
// ---------------------------------------------------------------------------

export const ERROR_CODES = [
  "validation_failed",
  "idempotency_key_required",
  "unauthorized",
  "not_found",
  "payload_too_large",
  "unsupported_media_type",
  "idempotency_key_reused",
  "internal",
  "unavailable",
] as const;
export type ErrorCode = (typeof ERROR_CODES)[number];

export const errorResponse = z.object({
  error: z.object({
    code: z.enum(ERROR_CODES),
    message: z.string(),
    details: z.unknown(),
  }),
});
export type ErrorResponse = z.infer<typeof errorResponse>;
