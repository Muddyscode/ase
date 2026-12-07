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

/**
 * Control characters other than tab, newline and carriage return, and lone
 * UTF-16 surrogates.
 * Postgres text cannot hold NUL, and a lone surrogate would be stored as a
 * different character from the one that was hashed.
 */
const LONE_SURROGATE = /\p{Cs}/u;
function safeText(s: string): boolean {
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    const control = c < 0x20 || c === 0x7f;
    if (control && c !== 0x09 && c !== 0x0a && c !== 0x0d) return false;
  }
  return !LONE_SURROGATE.test(s);
}

/** Words the agent writes: 1 to 1,000 characters, not only spaces. */
const words = z
  .string()
  .max(1000)
  .refine((s) => s.trim().length > 0, "must not be empty")
  .refine(safeText, "must not contain control characters");

const common = {
  task: words,
  reason: words,
};

/** Cards are dollar cards; transfers and bills move naira (ADR 0004). */
const amountIn = <C extends (typeof CURRENCIES)[number]>(currency: C) =>
  z.strictObject({ minor: minorUnits, currency: z.literal(currency) });

export const submitIntentRequest = z.discriminatedUnion("rail", [
  z.strictObject({
    rail: z.literal("card"),
    amount: amountIn("USD"),
    merchant: z.string().min(1).max(253).refine(safeText, "must not contain control characters"),
    ...common,
  }),
  z.strictObject({
    rail: z.literal("transfer"),
    amount: amountIn("NGN"),
    payeeId: z.uuid(),
    ...common,
  }),
  z.strictObject({
    rail: z.literal("bill"),
    amount: amountIn("NGN"),
    payeeId: z.uuid(),
    ...common,
  }),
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
  /** null only while the status is "evaluating" (ADR 0007, 2.6). */
  decision: z
    .object({
      outcome: z.enum(["approve", "review", "block"]),
      checks: z.array(check),
    })
    .nullable(),
  /**
   * Card intents: the locked quote, or else the newest (ADR 0008, 2.9). null
   * for transfers, bills, blocked or evaluating card intents.
   */
  fx: z
    .object({
      /** Naira per dollar, exact, 8 decimal places. */
      rate: z.string().regex(/^\d+\.\d{8}$/),
      /** The stored integer: kobo per dollar x 1,000,000. */
      rateMicro: z.string().regex(/^\d+$/),
      sell: amount,
      buy: amount,
      source: z.string(),
      rateAsOf: z.iso.datetime(),
      expiresAt: z.iso.datetime(),
      lockedAt: z.iso.datetime().nullable(),
    })
    .nullable(),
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
