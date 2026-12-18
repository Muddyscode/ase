// Zod schemas for the wire format. Imports nothing internal.
import { z } from "zod";

export const healthResponse = z.object({ ok: z.literal(true) });
export type HealthResponse = z.infer<typeof healthResponse>;

// ---------------------------------------------------------------------------
// Spend intents (ADR 0006)
// ---------------------------------------------------------------------------

export const RAILS = ["card", "transfer", "bill"] as const;
export { CURRENCIES, minorUnits, amount, type WireAmount } from "./money";
import { CURRENCIES, minorUnits, amount } from "./money";
export { INTENT_STATUSES } from "./intent-status";
import { INTENT_STATUSES } from "./intent-status";
import { paymentItem, paymentReceipt } from "./v1";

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

/**
 * POST /v1/payments: a person prepares a payment on the payments desk
 * (ADR 0018, 4.5). The same rails as an agent's request. The task is
 * optional: a person's reason is usually enough, and the desk says the rest.
 */
const deskCommon = { task: words.optional(), reason: words };
export const createPaymentRequest = z.discriminatedUnion("rail", [
  z.strictObject({
    rail: z.literal("card"),
    amount: amountIn("USD"),
    merchant: z.string().min(1).max(253).refine(safeText, "must not contain control characters"),
    ...deskCommon,
  }),
  z.strictObject({
    rail: z.literal("transfer"),
    amount: amountIn("NGN"),
    payeeId: z.uuid(),
    ...deskCommon,
  }),
  z.strictObject({
    rail: z.literal("bill"),
    amount: amountIn("NGN"),
    payeeId: z.uuid(),
    ...deskCommon,
  }),
]);
export type CreatePaymentRequest = z.infer<typeof createPaymentRequest>;

/** Printable ASCII, 1 to 255 characters. */
export const idempotencyKey = z.string().regex(/^[\x21-\x7e]{1,255}$/);

export const check = z.object({
  rule: z.string(),
  outcome: z.enum(["pass", "review", "block"]),
  code: z.string().nullable(),
  message: z.string(),
  details: z.record(z.string(), z.union([z.string(), z.number(), z.boolean(), z.null()])),
});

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
  /**
   * GET /v1/intents/:id only: the card on a card intent, once issued (ADR
   * 0012). The last 4 digits and nothing more, ever.
   */
  card: z
    .object({
      last4: z.string().regex(/^\d{4}$/),
      merchant: z.string(),
      limit: amount,
      status: z.enum(["active", "frozen", "closed"]),
      expiresAt: z.iso.datetime(),
    })
    .nullable()
    .optional(),
  /**
   * GET /v1/intents/:id only: why it ended without paying, when it did
   * (ADR 0013). A person's reason for rejecting is shown here, as written.
   */
  failure: z.object({ code: z.string(), message: z.string() }).nullable().optional(),
});
export type IntentResponse = z.infer<typeof intentResponse>;
export type CardWire = NonNullable<IntentResponse["card"]>;

// ---------------------------------------------------------------------------
// What an agent can see and do beyond asking (ADR 0012)
// ---------------------------------------------------------------------------

/** Zero is a valid amount here (nothing used yet), unlike in a request. */
const balance = z.strictObject({
  minor: z.string().regex(/^(0|[1-9][0-9]{0,18})$/),
  currency: z.enum(CURRENCIES),
});

export const budgetResponse = z.object({
  mandateVersion: z.number().int(),
  active: z.boolean(),
  period: z.enum(["day", "week", "month"]),
  periodStart: z.iso.datetime(),
  periodEnd: z.iso.datetime(),
  budget: balance,
  committed: balance,
  awaitingApproval: balance,
  remaining: balance,
  singlePaymentCap: balance,
  approvalThreshold: balance,
});
export type BudgetResponse = z.infer<typeof budgetResponse>;

export const agentPayee = z.object({
  id: z.uuid(),
  kind: z.enum(["bank_account", "biller"]),
  rail: z.enum(["transfer", "bill"]),
  label: z.string(),
  tags: z.array(z.string()),
  institution: z.string(),
  last4: z.string(),
  usableNow: z.boolean(),
  activeFrom: z.iso.datetime(),
});
export const agentPayeesResponse = z.object({ payees: z.array(agentPayee) });
export type AgentPayeesResponse = z.infer<typeof agentPayeesResponse>;

/** The merchant's order or invoice number: letters, digits, _ . : - only. */
export const checkoutRequest = z.strictObject({
  orderRef: z.string().regex(/^[A-Za-z0-9_.:-]{1,64}$/, "1 to 64 letters, digits, _ . : or -"),
});
export type CheckoutRequest = z.infer<typeof checkoutRequest>;

export const checkoutResponse = z.object({
  intentId: z.uuid(),
  /**
   * paid: the merchant took the card; settles when the capture arrives.
   * already_paid: a charge on this card was approved before; nothing posted.
   * declined: refused, with a short reason. unknown: no clear answer; check
   * the intent's status, never pay again by other means.
   */
  status: z.enum(["paid", "already_paid", "declined", "unknown"]),
  reason: z.string().nullable(),
  merchantRef: z.string().nullable(),
});
export type CheckoutResponse = z.infer<typeof checkoutResponse>;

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
  "intent_not_payable",
  "no_checkout",
  "conflict",
  "forbidden",
  "decision_refused",
  "internal",
  "unavailable",
  "rate_limited",
  "key_limit_exceeded",
  "invitation_invalid",
  "fresh_sign_in_required",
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

// --- People: the dashboard's routes (ADR 0013) -----------------------------

export const memberRole = z.enum(["owner", "approver", "payer", "finance_viewer", "developer"]);

export const meResponse = z.object({
  userId: z.uuid(),
  workspaceId: z.uuid(),
  role: memberRole,
});
export type MeResponse = z.infer<typeof meResponse>;

export const inboxItem = intentResponse.extend({ agentName: z.string() });
export type InboxItem = z.infer<typeof inboxItem>;

export const inboxResponse = z.object({
  items: z.array(inboxItem),
  /** Pass as ?after= for the next page; null at the end. */
  next: z.string().nullable(),
});
export type InboxResponse = z.infer<typeof inboxResponse>;

export const decisionRecord = z.object({
  outcome: z.enum(["approve", "review", "block"]),
  /** "engine", or the user id of the person who decided. */
  decidedBy: z.string(),
  reason: z.string().nullable(),
  decidedAt: z.iso.datetime(),
  checks: z.array(check),
});

export const intentDetailResponse = z.object({
  intent: intentResponse,
  agentName: z.string(),
  decisions: z.array(decisionRecord),
  failure: z.object({ code: z.string(), message: z.string() }).nullable(),
  cards: z.array(
    z.object({
      last4: z.string().regex(/^\d{4}$/),
      issuer: z.string(),
      merchant: z.string(),
      limit: amount,
      status: z.enum(["active", "frozen", "closed"]),
      expiresAt: z.iso.datetime(),
    }),
  ),
  attempts: z.array(
    z.object({
      attemptNo: z.number().int(),
      provider: z.string(),
      status: z.enum(["succeeded", "failed", "unknown"]),
      at: z.iso.datetime(),
    }),
  ),
  settlements: z.array(z.object({ kind: z.string(), amount })),
});
export type IntentDetailResponse = z.infer<typeof intentDetailResponse>;

/**
 * GET /v1/payments/{id} (ADR 0018, 4.5): the intent's whole story, as the
 * dashboard reads it, with who prepared it, the answers and the receipt.
 */
export const paymentDetailResponse = intentDetailResponse.extend({
  payment: paymentItem,
  /** Null until the payment is finished and sealed. */
  receipt: paymentReceipt.nullable(),
});
export type PaymentDetailResponse = z.infer<typeof paymentDetailResponse>;

export const approveRequest = z.strictObject({
  note: z.string().trim().max(500).optional(),
});
export const rejectRequest = z.strictObject({
  reason: z.string().trim().min(1).max(500),
});

export const memberDecisionResponse = z.object({
  intentId: z.uuid(),
  status: z.enum(INTENT_STATUSES),
});
export type MemberDecisionResponse = z.infer<typeof memberDecisionResponse>;

export const verifyResponse = z.object({
  ok: z.boolean(),
  /** Entries checked, when the whole chain holds; null when it breaks. */
  entries: z.number().int().nullable(),
  /** When not ok: where the chain first breaks, in words. */
  problem: z.string().nullable(),
});
export type VerifyResponse = z.infer<typeof verifyResponse>;

/** GET /v1/member/receipts/:intentId and the agent's GET /v1/receipts/:intentId. */
export const receiptResponse = z.object({
  intentId: z.uuid(),
  entries: z.array(
    z.object({
      seq: z.string(),
      kind: z.string(),
      intentId: z.uuid(),
      receiptSeq: z.string().nullable(),
      /** The exact bytes that were hashed; verify against these, not `body`. */
      canonical: z.string(),
      body: z.unknown(),
      hash: z.string(),
      prevHash: z.string().nullable(),
      signature: z.string(),
      keyId: z.string(),
    }),
  ),
  keys: z.array(z.unknown()),
});
export type ReceiptResponse = z.infer<typeof receiptResponse>;

// --- Sandbox access and the admin console (ADR 0014, 2.2; ADR 0015) --------

const accessRequestStatus = z.enum(["pending", "approved", "rejected"]);

/** GET /v1/account: who the signed-in person is and where their access stands. */
export const accountResponse = z.object({
  userId: z.uuid(),
  email: z.string().nullable(),
  operator: z.boolean(),
  membership: z.object({ workspaceId: z.uuid(), role: memberRole }).nullable(),
  request: z
    .object({
      id: z.uuid(),
      status: accessRequestStatus,
      createdAt: z.iso.datetime(),
      decidedAt: z.iso.datetime().nullable(),
    })
    .nullable(),
  /** When a rejected person may ask again; null if they may ask now or need not. */
  askAgainAt: z.iso.datetime().nullable(),
});
export type AccountResponse = z.infer<typeof accountResponse>;

/** POST /v1/account/access-request. Lengths are checked again by the use case. */
export const accessRequestBody = z.strictObject({
  name: z.string().max(400),
  building: z.string().max(2000),
  company: z.string().max(400).optional(),
});

export const adminOverviewResponse = z.object({
  signedIn: z.number().int(),
  requests: z.number().int(),
  pending: z.number().int(),
  approved: z.number().int(),
  rejected: z.number().int(),
  sandboxes: z.number().int(),
  paused: z.number().int(),
  callsToday: z.number().int(),
  callsMonth: z.number().int(),
  inputTokensMonth: z.number().int(),
  outputTokensMonth: z.number().int(),
  /** Micro-dollars: millionths of a US dollar. */
  costMonthMicroUsd: z.number().int(),
  sandboxCostMonthMicroUsd: z.number().int(),
  limitMicroUsd: z.number().int(),
  checksEnabled: z.boolean(),
});
export type AdminOverviewResponse = z.infer<typeof adminOverviewResponse>;

export const adminRequestItem = z.object({
  id: z.uuid(),
  email: z.string().nullable(),
  name: z.string(),
  building: z.string(),
  company: z.string().nullable(),
  status: accessRequestStatus,
  note: z.string().nullable(),
  workspaceId: z.uuid().nullable(),
  createdAt: z.iso.datetime(),
  decidedAt: z.iso.datetime().nullable(),
});
export const adminRequestsResponse = z.object({ items: z.array(adminRequestItem) });
export type AdminRequestsResponse = z.infer<typeof adminRequestsResponse>;
export type AdminRequestItem = z.infer<typeof adminRequestItem>;

export const adminSandboxItem = z.object({
  workspaceId: z.uuid(),
  name: z.string(),
  ownerEmail: z.string().nullable(),
  createdAt: z.iso.datetime(),
  status: z.enum(["active", "paused", "removed"]),
  dailyLimit: z.number().int(),
  intentsToday: z.number().int(),
  intentsMonth: z.number().int(),
  claudeCallsMonth: z.number().int(),
  costMonthMicroUsd: z.number().int(),
  lastActivityAt: z.iso.datetime().nullable(),
});
export const adminSandboxesResponse = z.object({ items: z.array(adminSandboxItem) });
export type AdminSandboxesResponse = z.infer<typeof adminSandboxesResponse>;
export type AdminSandboxItem = z.infer<typeof adminSandboxItem>;

export const adminRejectBody = z.strictObject({ note: z.string().max(2000).optional() });
export const adminLimitBody = z.strictObject({ limit: z.number().int() });
export const adminSettingsBody = z.strictObject({
  limitMicroUsd: z.number().int().nullable().optional(),
  checksEnabled: z.boolean().nullable().optional(),
});
export const adminSettingsResponse = z.object({
  limitMicroUsd: z.number().int(),
  checksEnabled: z.boolean(),
});
export const adminApproveResponse = z.object({ workspaceId: z.uuid(), created: z.boolean() });
export const okResponse = z.object({ ok: z.literal(true) });

/** GET /v1/member/agents. */
export const agentsResponse = z.object({
  items: z.array(
    z.object({
      id: z.uuid(),
      name: z.string(),
      status: z.enum(["active", "paused"]),
      keyPrefix: z.string(),
      keyCreatedAt: z.iso.datetime(),
    }),
  ),
});
export type AgentsResponse = z.infer<typeof agentsResponse>;

/** POST /v1/member/agents/:id/key. The key is shown here once and never again. */
export const newKeyResponse = z.object({
  agentId: z.uuid(),
  key: z.string(),
  keyPrefix: z.string(),
  keyCreatedAt: z.iso.datetime(),
});
export type NewKeyResponse = z.infer<typeof newKeyResponse>;

// --- The rebuild's API (ADR 0018) ------------------------------------------

export * as v1 from "./v1";
