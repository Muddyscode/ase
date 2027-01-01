// Wire shapes for the rebuild's API (ADR 0018, section 4). Imports only
// ./money and ./intent-status. A person prepares a payment on the desk with submitIntentRequest. Every list is newest first,
// 50 a page, with a `before` cursor (ADR 0018, assumption 6).
import { z } from "zod";
import { INTENT_STATUSES } from "./intent-status";
import { amount, minorUnits } from "./money";

// --- Shared ----------------------------------------------------------------

export const ROLES = ["owner", "approver", "payer", "finance_viewer", "developer"] as const;
export const role = z.enum(ROLES);
export type Role = z.infer<typeof role>;

export const AUDIENCES = ["household", "founder", "business"] as const;
export const audience = z.enum(AUDIENCES);
export type Audience = z.infer<typeof audience>;

/** Zero or more minor units, as a string. Prices and fees can be free. */
export const minorOrZero = z
  .string()
  .regex(/^(0|[1-9][0-9]{0,17})$/, "a whole number of minor units, as a string");

const naira = z.strictObject({ minor: minorUnits, currency: z.literal("NGN") });
const nairaOrZero = z.strictObject({ minor: minorOrZero, currency: z.literal("NGN") });

const isoTime = z.iso.datetime({ offset: true });
const isoDay = z.iso.date();

/** One line of plain words: 1 to `max` characters, not only spaces. */
const line = (max: number) =>
  z
    .string()
    .max(max)
    .refine((s) => s.trim().length > 0, "must not be empty")
    .refine(
      (s) => ![...s].some((c) => c.charCodeAt(0) < 0x20 || c.charCodeAt(0) === 0x7f),
      "must be one line of plain text",
    );

/** `?before=<cursor>&limit=<1..50>`. The cursor is the last item's id or seq. */
export const pageQuery = z.strictObject({
  before: z.string().min(1).max(64).optional(),
  limit: z.coerce.number().int().min(1).max(50).default(50),
});
export type PageQuery = z.infer<typeof pageQuery>;

/** Every list answers its items and the cursor for the next page, or null. */
const page = <T extends z.ZodType>(item: T) =>
  z.object({ items: z.array(item), next: z.string().nullable() });

/** Header that names the workspace on every person request (Q3 a). */
export const WORKSPACE_HEADER = "X-Workspace";
export const workspaceHeader = z.uuid();

/** Header that names the console session on every console request. */
export const CONSOLE_SESSION_HEADER = "X-Console-Session";

// The rebuild adds three error codes to ERROR_CODES in ./index:
// key_limit_exceeded (422), invitation_invalid (410), fresh_sign_in_required (401).

// --- 4.1 Agent API -----------------------------------------------------------

export const SCOPES = ["payments:create", "receipts:read", "webhooks:manage"] as const;
export const scope = z.enum(SCOPES);
export type Scope = z.infer<typeof scope>;

// --- 4.2 The person's workspace ------------------------------------------------

export const membership = z.object({
  workspaceId: z.uuid(),
  workspaceName: z.string(),
  role,
  /** Only approvers have one. */
  approvalLimit: naira.nullable(),
});
export type Membership = z.infer<typeof membership>;

export const meV1Response = z.object({
  userId: z.uuid(),
  email: z.string().nullable(),
  workspaces: z.array(membership),
});
export type MeV1Response = z.infer<typeof meV1Response>;

export const PAUSE_FOR = ["1h", "until_morning", "until_resumed"] as const;

export const pauseState = z.object({
  paused: z.boolean(),
  /** Null while paused until someone resumes, or when not paused. */
  until: isoTime.nullable(),
  since: isoTime.nullable(),
});

export const workspaceResponse = z.object({
  id: z.uuid(),
  name: z.string(),
  audience: audience.nullable(),
  mode: z.enum(["sandbox", "live"]),
  onboardedAt: isoTime.nullable(),
  /** False once the first live payment has settled (rule 3). */
  audienceChangeable: z.boolean(),
  pause: pauseState,
});
export type WorkspaceResponse = z.infer<typeof workspaceResponse>;

export const patchWorkspaceRequest = z
  .strictObject({ name: line(80).optional(), audience: audience.optional() })
  .refine((b) => b.name !== undefined || b.audience !== undefined, "nothing to change");

export const onboardingRequest = z.strictObject({
  audience,
  /** The answers from screens 39 to 45, kept as given. */
  answers: z.record(
    z.string().max(64),
    z.union([z.string().max(500), z.array(z.string().max(100)).max(20), z.boolean()]),
  ),
});

export const onboardingResponse = workspaceResponse.extend({
  /** The limits typed are an agent's rules now. False: none given, or no agent yet. */
  limitsApplied: z.boolean(),
});
export type OnboardingResponse = z.infer<typeof onboardingResponse>;

/** POST /v1/workspace/sandbox/refill: `added` is null when it was already full. */
export const refillSandboxResponse = z.object({ added: amount.nullable(), balance: amount });
export type RefillSandboxResponse = z.infer<typeof refillSandboxResponse>;

/** "22:00 to 07:00": the quiet hours typed at setup. Nothing is paid inside them. */
export const QUIET_HOURS =
  /^([01]?\d|2[0-3]):([0-5]\d)\s*(?:to|-|\u2013)\s*([01]?\d|2[0-3]):([0-5]\d)$/i;

export const pauseRequest = z.strictObject({ for: z.enum(PAUSE_FOR) });

export const ACTORS = ["person", "agent", "operator", "system"] as const;

export const activityItem = z.object({
  seq: z.string(),
  at: isoTime,
  actor: z.enum(ACTORS),
  /** The person's name, the agent's name, or null for the system. */
  actorName: z.string().nullable(),
  kind: z.string(),
  summary: z.string(),
  targetId: z.uuid().nullable(),
});
export const activityResponse = page(activityItem);
export type ActivityResponse = z.infer<typeof activityResponse>;

// --- 4.3 People and invitations ------------------------------------------------

export const memberItem = z.object({
  userId: z.uuid(),
  name: z.string().nullable(),
  /** Only owners see emails. */
  email: z.string().nullable(),
  role,
  approvalLimit: naira.nullable(),
  joinedAt: isoTime,
});
export const membersResponse = z.object({ items: z.array(memberItem) });
export type MembersResponse = z.infer<typeof membersResponse>;

/** An approver needs a limit, and only an approver has one (0021). */
const limitFitsRole = (b: { role: Role; approvalLimit?: { minor: string } | null | undefined }) =>
  (b.role === "approver") === (b.approvalLimit != null);
const limitRule = {
  message: "an approver needs an approval limit, and only an approver has one",
  path: ["approvalLimit"],
};

export const patchMemberRequest = z
  .strictObject({ role, approvalLimit: naira.nullable().optional() })
  .refine(limitFitsRole, limitRule);

const email = z
  .string()
  .max(254)
  .transform((s) => s.trim().toLowerCase())
  .pipe(z.email());

export const createInvitationRequest = z
  .strictObject({ email, role, approvalLimit: naira.nullable().optional() })
  .refine(limitFitsRole, limitRule);

export const invitationItem = z.object({
  id: z.uuid(),
  email: z.string(),
  role,
  approvalLimit: naira.nullable(),
  invitedBy: z.uuid(),
  createdAt: isoTime,
  expiresAt: isoTime,
});
export const invitationsResponse = z.object({ items: z.array(invitationItem) });

/**
 * The link holds the token. It is answered once, to the owner, because
 * invitations are not emailed yet (ADR 0018, assumption 5).
 */
export const createInvitationResponse = z.object({
  invitation: invitationItem,
  link: z.url(),
});

export const acceptInvitationRequest = z.strictObject({
  token: z.string().regex(/^[A-Za-z0-9_-]{32,128}$/),
});
export const acceptInvitationResponse = z.object({ workspaceId: z.uuid(), role });

// --- 4.4 Rules: ladder and mandates -------------------------------------------

export const ladder = z.object({
  version: z.number().int().min(1),
  /** Above this, the owner approves and a second person confirms (rule 11). */
  singleApproverMax: naira,
  /** Rule 13: night is fixed, 22:00 to 06:00 in `timezone`. Read only. */
  nightStarts: z.string().regex(/^[0-2][0-9]:[0-5][0-9]$/),
  nightEnds: z.string().regex(/^[0-2][0-9]:[0-5][0-9]$/),
  timezone: z.string(),
  /** How long a payee with new bank details needs a person (rule 13). */
  bankChangeHoldHours: z.number().int().min(24).max(168),
  createdAt: isoTime,
});
export type Ladder = z.infer<typeof ladder>;

export const putLadderRequest = z.strictObject({
  singleApproverMax: naira,
  timezone: z.string().min(1).max(64),
  bankChangeHoldHours: z.number().int().min(24).max(168),
});

export const PERIODS = ["day", "week", "month"] as const;

/** Zero is allowed: a threshold of zero sends every payment to a person. */
const amountOrZero = z.strictObject({ minor: minorOrZero, currency: amount.shape.currency });

/** One version of an agent's mandate (ADR 0003). Each edit is a new version. */
export const mandateVersion = z.object({
  id: z.uuid(),
  version: z.number().int().min(1),
  purpose: z.string(),
  period: z.enum(PERIODS),
  /** What the agent may spend each period. */
  budget: amount,
  /** The most for one payment. */
  singleCap: amount,
  /** Above this, a person approves. */
  approvalThreshold: amountOrZero,
  maxRequestsPerHour: z.number().int().min(1).max(10_000),
  /** Rule 13: may the agent pay between 22:00 and 06:00 without a person. */
  allowNight: z.boolean(),
  activeFrom: isoTime,
  createdAt: isoTime,
});
/** One rule set: an agent's mandate in one currency (unit 34). */
export const mandateItem = z.object({
  agentId: z.uuid(),
  agentName: z.string(),
  current: mandateVersion,
  /** Every version, newest first. */
  versions: z.array(mandateVersion),
});
export const mandatesResponse = z.object({ items: z.array(mandateItem) });
export type MandatesResponse = z.infer<typeof mandatesResponse>;

/**
 * A new version of the mandate whose current version is `{id}`. The payee
 * rules and the time window carry over unchanged.
 */
export const putMandateRequest = z
  .strictObject({
    purpose: line(500),
    period: z.enum(PERIODS),
    budget: amount,
    singleCap: amount,
    approvalThreshold: amountOrZero,
    maxRequestsPerHour: z.number().int().min(1).max(10_000),
    allowNight: z.boolean(),
  })
  .refine(
    (m) =>
      m.budget.currency === m.singleCap.currency &&
      m.singleCap.currency === m.approvalThreshold.currency,
    "the three amounts are in one currency",
  )
  .refine(
    (m) =>
      BigInt(m.approvalThreshold.minor) <= BigInt(m.singleCap.minor) &&
      BigInt(m.singleCap.minor) <= BigInt(m.budget.minor),
    "the approval threshold is at most the single cap, and the single cap at most the budget",
  );

// --- 4.5 Payments and approvals ----------------------------------------------

export const ANSWERS = ["approve", "decline"] as const;

export const approvalRecord = z.object({
  userId: z.uuid(),
  name: z.string().nullable(),
  step: z.union([z.literal(1), z.literal(2)]),
  answer: z.enum(ANSWERS),
  reason: z.string().nullable(),
  at: isoTime,
});

export const paymentsQuery = pageQuery.extend({
  state: z.enum(INTENT_STATUSES).optional(),
  payeeId: z.uuid().optional(),
  /** Only payments in this currency (unit 38: a founder's dollar bills). */
  currency: amount.shape.currency.optional(),
  from: isoDay.optional(),
  to: isoDay.optional(),
});

/** One payment in GET /v1/payments, any state. */
export const paymentItem = z.object({
  intentId: z.uuid(),
  status: z.enum(INTENT_STATUSES),
  rail: z.string(),
  amount,
  /** What it is worth in naira; null for a dollar payment with no quote. */
  nairaValue: naira.nullable(),
  /** False for a dollar payment whose price is only the newest quote. */
  priceLocked: z.boolean(),
  merchant: z.string().nullable(),
  payeeId: z.uuid().nullable(),
  task: z.string(),
  reason: z.string(),
  agentName: z.string(),
  /** Null: the agent prepared it. */
  preparedBy: z.uuid().nullable(),
  answers: z.array(approvalRecord),
  createdAt: isoTime,
});
export type PaymentItem = z.infer<typeof paymentItem>;
export const paymentsResponse = page(paymentItem);
export type PaymentsResponse = z.infer<typeof paymentsResponse>;

/** GET /v1/payments/summary: the homes' figures (unit 38). */
export const SUMMARY_PERIODS = ["week", "month"] as const;
export const paymentsSummaryQuery = z.strictObject({
  /** This week (Monday to Sunday) or this calendar month, in the workspace's time zone. */
  period: z.enum(SUMMARY_PERIODS).default("month"),
});

/** One currency's share of a stage: how many payments and what they add up to. */
const stageLine = z.object({
  currency: amount.shape.currency,
  count: z.number().int().min(1),
  total: amount,
});

export const paymentsSummaryResponse = z.object({
  period: z.enum(SUMMARY_PERIODS),
  /** The window, both days inclusive, in `timezone`. */
  from: isoDay,
  to: isoDay,
  timezone: z.string(),
  /**
   * Settled inside the window, by the day each one settled. `nairaValue` is
   * what they cost in naira at the locked prices; null when a dollar payment
   * in it has no locked price.
   */
  paid: z.array(stageLine.extend({ nairaValue: nairaOrZero.nullable() })),
  /** Where things stand now, whatever the day they started. */
  now: z.object({
    /** Waiting for a person's answer. */
    waiting: z.array(stageLine),
    /** Approved or cleared and on their way: not paid yet. */
    moving: z.array(stageLine),
    /** Stuck: a rail needs someone to look. */
    attention: z.array(stageLine),
  }),
  /** Declined, expired, blocked, voided or failed inside the window, by the day they started. */
  stopped: z.number().int().min(0),
});
export type PaymentsSummaryResponse = z.infer<typeof paymentsSummaryResponse>;

/**
 * GET and POST /v1/balances: a balance a person types in, for runway
 * (unit 45, migration 0041). Àṣẹ can't read a bank balance yet, so the
 * newest typed figure in each currency stands in for it.
 */
export const typeBalanceRequest = z.strictObject({
  currency: amount.shape.currency,
  /** Zero is allowed: an empty account is a real balance. */
  amountMinor: minorOrZero,
});
export type TypeBalanceRequest = z.infer<typeof typeBalanceRequest>;

export const balanceItem = z.object({
  balance: z.strictObject({ minor: minorOrZero, currency: amount.shape.currency }),
  typedBy: z.object({ userId: z.string(), name: z.string().nullable() }),
  typedAt: isoTime,
  /** Typed more than 30 days ago: show it as out of date. */
  stale: z.boolean(),
  runway: z.object({
    /** What a month costs in this currency at the recent pace. */
    monthly: z.strictObject({ minor: minorOrZero, currency: amount.shape.currency }),
    /** Days the pace was read over: 90, or fewer for a young workspace. */
    basisDays: z.number().int().min(1),
    /** Months the balance lasts, rounded down to one decimal; null when nothing was paid. */
    months: z.number().min(0).nullable(),
  }),
});
export type BalanceItem = z.infer<typeof balanceItem>;

export const balancesResponse = z.object({ items: z.array(balanceItem) });
export type BalancesResponse = z.infer<typeof balancesResponse>;

/** The receipt in short; the full text is GET /v1/member/receipts/{intentId}. */
export const paymentReceipt = z.object({
  /** The receipt's place in the workspace chain, which gives it its number. */
  seq: z.string().regex(/^[0-9]+$/),
  /** The receipt and its addenda. */
  entries: z.number().int().min(1),
  /** The newest entry's hash. */
  head: z.string().regex(/^[0-9a-f]{64}$/),
  keyIds: z.array(z.string()),
});

/** GET /v1/receipts/{intentId}/verify. */
export const receiptVerifyResponse = z.object({
  intentId: z.uuid(),
  ok: z.boolean(),
  /** Entries checked, when they all hold. */
  entries: z.number().int().nullable(),
  /** When not ok: the first entry that fails, and why in words. */
  problem: z
    .object({
      code: z.string(),
      /** The entry's place in the workspace chain; null when nothing is sealed. */
      seq: z
        .string()
        .regex(/^[0-9]+$/)
        .nullable(),
      detail: z.string(),
    })
    .nullable(),
});
export type ReceiptVerifyResponse = z.infer<typeof receiptVerifyResponse>;

/** Rule 19: declining needs no reason, but takes one. */
export const approvalAnswerRequest = z.strictObject({
  answer: z.enum(ANSWERS),
  reason: line(1000).optional(),
});

/** One payment in the approvals inbox. */
export const approvalItem = z.object({
  intentId: z.uuid(),
  agentName: z.string(),
  rail: z.string(),
  amount,
  /**
   * What it is worth in naira: the amount, or a dollar payment's price. Null
   * for a dollar payment with no quote yet.
   */
  nairaValue: naira.nullable(),
  /** False: the dollar price is the newest quote, and approving locks a fresh one. */
  priceLocked: z.boolean(),
  merchant: z.string().nullable(),
  payeeId: z.uuid().nullable(),
  task: z.string(),
  reason: z.string(),
  /** Null: the agent prepared it. */
  preparedBy: z.uuid().nullable(),
  /** The step this person would take: 2 confirms the owner's yes. */
  step: z.union([z.literal(1), z.literal(2)]),
  /** Above ₦5,000,000: the app asks them to sign in again first (rule 18). */
  needsFreshSignIn: z.boolean(),
  answers: z.array(approvalRecord),
  createdAt: isoTime,
  /** When it expires if nobody answers (rule 15). */
  expiresAt: isoTime,
});
export type ApprovalItem = z.infer<typeof approvalItem>;
export const approvalsResponse = z.object({ items: z.array(approvalItem) });
export type ApprovalsResponse = z.infer<typeof approvalsResponse>;

export const approvalAnswerResponse = z.object({
  intentId: z.uuid(),
  /** What the payment is now: still waiting for a second person, paid, or declined. */
  status: z.string(),
  step: z.union([z.literal(1), z.literal(2)]),
});
export type ApprovalAnswerResponse = z.infer<typeof approvalAnswerResponse>;

export const payeeItem = z.object({
  id: z.uuid(),
  name: z.string(),
  bankCode: z.string(),
  accountLast4: z.string().regex(/^[0-9]{4}$/),
  /** The account holder's name as the bank's name check returned it, for the read-back. */
  verifiedName: z.string(),
  /** The cooling-off period ends here; an agent can't pay the payee before (ADR 0004). */
  activeFrom: isoTime,
  /** Set while a bank detail change is on hold (rule 13). */
  holdUntil: isoTime.nullable(),
  /** The payee these details replaced, when they are a bank detail change. */
  replaces: z.uuid().nullable(),
  createdAt: isoTime,
});
export type PayeeItem = z.infer<typeof payeeItem>;
export const payeesResponse = z.object({ items: z.array(payeeItem) });
export type PayeesResponse = z.infer<typeof payeesResponse>;

export const createPayeeRequest = z.strictObject({
  /** 100 characters, the database's limit (migration 0004). */
  name: line(100),
  bankCode: z.string().regex(/^[0-9]{3,6}$/),
  accountNumber: z.string().regex(/^[0-9]{10}$/),
});
export const patchPayeeRequest = z
  .strictObject({
    name: line(100).optional(),
    bankCode: z
      .string()
      .regex(/^[0-9]{3,6}$/)
      .optional(),
    accountNumber: z
      .string()
      .regex(/^[0-9]{10}$/)
      .optional(),
  })
  .refine((b) => Object.keys(b).length > 0, "nothing to change")
  .refine(
    (b) => (b.bankCode === undefined) === (b.accountNumber === undefined),
    "a bank change names both the bank and the account number",
  );

// --- 4.6 Uploads ---------------------------------------------------------------

export const DOCUMENT_KINDS = [
  "invoice",
  "receipt",
  "payee_list",
  "bank_statement",
  "business_paper",
] as const;
export const DOCUMENT_TYPES = ["application/pdf", "image/png", "image/jpeg", "text/csv"] as const;
export const MAX_UPLOAD_BYTES = 10 * 1024 * 1024;

export const createDocumentRequest = z.strictObject({
  kind: z.enum(DOCUMENT_KINDS),
  fileName: line(255),
  mime: z.enum(DOCUMENT_TYPES),
  sizeBytes: z.number().int().min(1).max(MAX_UPLOAD_BYTES),
  sha256: z.string().regex(/^[0-9a-f]{64}$/),
});

export const DOCUMENTS_BUCKET = "documents";

/**
 * The browser then puts the file at `uploadUrl` itself, with the person's own
 * Supabase session (Authorization: Bearer, and the project's publishable key
 * as apikey), under the 0024 storage policies. The file never passes through
 * the API, and the API needs no Supabase service key. Then it calls
 * POST /v1/documents/{id}/done.
 */
export const createDocumentResponse = z.object({
  id: z.uuid(),
  bucket: z.literal(DOCUMENTS_BUCKET),
  /** Where the file goes in the bucket: {workspace}/{id}. */
  path: z.string(),
  uploadUrl: z.url(),
  /** Other papers here with the same SHA-256. Allowed; the app warns. */
  sameFile: z.number().int().min(0),
});

export const EXTRACTION_STATUSES = ["pending", "done", "failed", "skipped_cap"] as const;

const paperFields = z.record(z.string(), z.unknown());

export const documentItem = z.object({
  id: z.uuid(),
  kind: z.enum(DOCUMENT_KINDS),
  fileName: z.string(),
  mime: z.enum(DOCUMENT_TYPES),
  sizeBytes: z.number().int(),
  /** When the API saw the file in the bucket; null until then. It is read only after. */
  uploadedAt: isoTime.nullable(),
  extractionStatus: z.enum(EXTRACTION_STATUSES),
  /** What Claude read, shown as a suggestion only (rule 27). */
  suggestion: paperFields.nullable(),
  /** The person's own version once checked; null if they set it aside. */
  confirmed: paperFields.nullable(),
  reviewedAt: isoTime.nullable(),
  createdAt: isoTime,
});
export const documentsResponse = page(documentItem);

/**
 * Accept the suggestion as it is, send your own version in `corrected`, or
 * neither to set the reading aside. Not both.
 */
export const reviewDocumentRequest = z
  .strictObject({
    accept: z.boolean(),
    /** The person's own version, when they change the suggestion. */
    corrected: paperFields.optional(),
  })
  .refine((r) => !(r.accept && r.corrected !== undefined), {
    message: "accept the suggestion or send your own version, not both",
    path: ["corrected"],
  });

export type CreateDocumentResponse = z.infer<typeof createDocumentResponse>;
export type DocumentItem = z.infer<typeof documentItem>;
export type DocumentsResponse = z.infer<typeof documentsResponse>;

// --- 4.7 Notices -----------------------------------------------------------------

export const NOTICE_KINDS = [
  "approval_waiting",
  "daily_summary",
  "payment_problem",
  "product_news",
  "repeating_payment",
  "supplier_bill",
] as const;

export const notificationItem = z.object({
  id: z.uuid(),
  kind: z.enum(NOTICE_KINDS),
  title: z.string(),
  body: z.string(),
  intentId: z.uuid().nullable(),
  repeatingId: z.uuid().nullable(),
  /** The supplier and bill it is about (unit 65). */
  supplierId: z.uuid().nullable(),
  billId: z.uuid().nullable(),
  createdAt: isoTime,
  readAt: isoTime.nullable(),
});
export const notificationsResponse = page(notificationItem).extend({
  unread: z.number().int().min(0),
});

export type NotificationItem = z.infer<typeof notificationItem>;
export type NotificationsResponse = z.infer<typeof notificationsResponse>;

export const markReadRequest = z.union([
  z.strictObject({ ids: z.array(z.uuid()).min(1).max(50) }),
  z.strictObject({ all: z.literal(true) }),
]);
export type MarkReadRequest = z.infer<typeof markReadRequest>;
/** How many this call marked, and how many are still unread. */
export const markReadResponse = z.object({
  marked: z.number().int().min(0),
  unread: z.number().int().min(0),
});
export type MarkReadResponse = z.infer<typeof markReadResponse>;

export const notificationPreferences = z.strictObject({
  approvalsWaiting: z.boolean(),
  dailySummary: z.boolean(),
  paymentProblems: z.boolean(),
  productNews: z.boolean(),
  repeatingPayments: z.boolean(),
});
export type NotificationPreferences = z.infer<typeof notificationPreferences>;

// --- 4.8 Plan and invoices -------------------------------------------------------

export const planResponse = z.object({
  audience,
  monthlyPrice: nairaOrZero,
  perPaymentFee: nairaOrZero,
});
export type PlanResponse = z.infer<typeof planResponse>;

export const INVOICE_STATUSES = ["draft", "issued", "paid", "void"] as const;

export const invoiceItem = z.object({
  id: z.uuid(),
  period: isoDay,
  audience,
  monthlyPrice: nairaOrZero,
  perPaymentFee: nairaOrZero,
  settledPayments: z.number().int().min(0),
  fees: nairaOrZero,
  total: naira,
  status: z.enum(INVOICE_STATUSES),
  issuedAt: isoTime.nullable(),
  paidAt: isoTime.nullable(),
});
export type InvoiceItem = z.infer<typeof invoiceItem>;
export const invoicesResponse = page(invoiceItem);
export type InvoicesResponse = z.infer<typeof invoicesResponse>;

// --- 4.9 Developers ----------------------------------------------------------------

const keyLimits = {
  limitPerPayment: naira.nullable(),
  limitPerDay: naira.nullable(),
  limitRequestsPerMinute: z.number().int().min(1).max(600).nullable(),
};

export const keyItem = z.object({
  id: z.uuid(),
  prefix: z.string(),
  agentId: z.uuid(),
  agentName: z.string(),
  environment: z.enum(["sandbox", "live"]),
  scopes: z.array(scope).min(1),
  ...keyLimits,
  createdAt: isoTime,
  lastUsedAt: isoTime.nullable(),
  revokedAt: isoTime.nullable(),
});
export type KeyItem = z.infer<typeof keyItem>;
export const keysResponse = z.object({ items: z.array(keyItem) });
export type KeysResponse = z.infer<typeof keysResponse>;

/** GET /v1/agents (screen 27): never the payments desk, never a key. */
export const agentItem = z.object({
  id: z.uuid(),
  name: z.string(),
  status: z.enum(["active", "paused"]),
  /** Keys not yet revoked. None: the agent is disconnected. */
  activeKeys: z.number().int().min(0),
  /** The latest request from any of its keys in the last 30 days. */
  lastUsedAt: isoTime.nullable(),
  createdAt: isoTime,
});
export type AgentItem = z.infer<typeof agentItem>;
export const agentsResponse = z.object({ items: z.array(agentItem) });
export type AgentsResponse = z.infer<typeof agentsResponse>;

/** The key itself, answered once, in the answer that makes it (rule 42). */
export const newKeyResponse = z.object({ key: keyItem, secret: z.string().min(20) });
export type NewKeyResponse = z.infer<typeof newKeyResponse>;

export const KEY_REQUEST_STATUSES = ["waiting", "approved", "rejected"] as const;

/**
 * Asking for a key. Once you approve it in the console, an owner or
 * developer makes the key with newKeyBody and sees it once. The agent and
 * limits are chosen then, not here (unit 26: key_requests in 0027 carries
 * neither).
 */
export const keyRequestBody = z
  .strictObject({
    purpose: line(1000),
    environment: z.enum(["sandbox", "live"]),
    scopes: z.array(scope).min(1).max(3),
  })
  .refine((b) => new Set(b.scopes).size === b.scopes.length, "each scope once");

/** Making the key from an approved request: which agent holds it, and its limits. */
export const newKeyBody = z
  .strictObject({
    agentId: z.uuid(),
    ...keyLimits,
    limitPerPayment: naira.nullable().default(null),
    limitPerDay: naira.nullable().default(null),
    limitRequestsPerMinute: z.number().int().min(1).max(600).nullable().default(null),
  })
  .refine(
    (b) =>
      b.limitPerDay === null ||
      b.limitPerPayment === null ||
      BigInt(b.limitPerDay.minor) >= BigInt(b.limitPerPayment.minor),
    "the day's limit is at least the payment limit",
  );

export const keyRequestItem = z.object({
  id: z.uuid(),
  purpose: z.string(),
  environment: z.enum(["sandbox", "live"]),
  scopes: z.array(scope),
  status: z.enum(KEY_REQUEST_STATUSES),
  source: z.enum(["app", "public_page", "onboarding"]),
  createdAt: isoTime,
  decidedAt: isoTime.nullable(),
  /** Your note when you approved or rejected it, if you left one. */
  decisionNote: z.string().nullable(),
  /** The key made from it once approved, if made yet. */
  keyId: z.uuid().nullable(),
});
export type KeyRequestItem = z.infer<typeof keyRequestItem>;
export const keyRequestsResponse = page(keyRequestItem);
export type KeyRequestsResponse = z.infer<typeof keyRequestsResponse>;

/** The public Developers page form. Rate limited per address. */
/** How many payments a month a developer expects (screen 52). */
export const MONTHLY_PAYMENT_BANDS = [
  "under_100",
  "100_to_1000",
  "1000_to_10000",
  "over_10000",
] as const;
export type MonthlyPaymentBand = (typeof MONTHLY_PAYMENT_BANDS)[number];

export const publicKeyRequestBody = z.strictObject({
  name: line(120),
  email,
  company: line(120).optional(),
  purpose: line(1000),
  /** The agent or framework they build with. */
  framework: line(120),
  monthlyPayments: z.enum(MONTHLY_PAYMENT_BANDS),
  /** Kept for the console to read. Àṣẹ never calls it. */
  callbackUrl: z
    .url({ protocol: /^https$/ })
    .max(2000)
    .optional(),
});
export type PublicKeyRequestBody = z.infer<typeof publicKeyRequestBody>;
/** Nothing about the request comes back: the page answers the same for everyone. */
export const publicKeyRequestResponse = z.object({ received: z.literal(true) });
export type PublicKeyRequestResponse = z.infer<typeof publicKeyRequestResponse>;

// --- Webhooks (Q2 a) ------------------------------------------------------------------

export const WEBHOOK_EVENTS = [
  "intent.approved",
  "intent.blocked",
  "intent.waiting",
  "intent.declined",
  "intent.settled",
  "intent.failed",
] as const;

export const webhookEndpoint = z.object({
  id: z.uuid(),
  url: z.url({ protocol: /^https$/ }),
  events: z.array(z.enum(WEBHOOK_EVENTS)).min(1),
  createdAt: isoTime,
  disabledAt: isoTime.nullable(),
  /** Who turned it off: a person, a key, or Àṣẹ after five deliveries in a row gave up. */
  disabledReason: z.enum(["by_person", "by_key", "failing"]).nullable(),
});
export const webhookEndpointsResponse = z.object({ items: z.array(webhookEndpoint) });

export const createWebhookEndpointRequest = z
  .strictObject({
    url: z.url({ protocol: /^https$/ }).max(2000),
    events: z.array(z.enum(WEBHOOK_EVENTS)).min(1),
  })
  .refine((b) => new Set(b.events).size === b.events.length, "each event once");

/** The signing secret, answered once. */
export const createWebhookEndpointResponse = z.object({
  endpoint: webhookEndpoint,
  secret: z.string().min(32),
});

/** What the worker sends. Signed in the `Ase-Signature` header. */
export const webhookPayload = z.object({
  id: z.uuid(),
  event: z.enum(WEBHOOK_EVENTS),
  createdAt: isoTime,
  intentId: z.uuid(),
  status: z.string(),
});
export const WEBHOOK_SIGNATURE_HEADER = "Ase-Signature";
/** The delivery's id, the same on every try, so an agent can drop repeats. */
export const WEBHOOK_DELIVERY_HEADER = "Ase-Delivery";

/** One try history per event and payment. Retries: 1m, 5m, 30m, 2h, 6h, 12h, 24h. */
export const webhookDeliveryItem = z.object({
  id: z.uuid(),
  event: z.enum(WEBHOOK_EVENTS),
  intentId: z.uuid(),
  state: z.enum(["pending", "delivered", "dead"]),
  attempts: z.int().min(0).max(8),
  lastStatus: z.int().min(100).max(599).nullable(),
  lastError: z.string().nullable(),
  nextAttemptAt: isoTime.nullable(),
  createdAt: isoTime,
  deliveredAt: isoTime.nullable(),
});
export const webhookDeliveriesResponse = page(webhookDeliveryItem);

export type WebhookEndpoint = z.infer<typeof webhookEndpoint>;
export type WebhookEndpointsResponse = z.infer<typeof webhookEndpointsResponse>;
export type CreateWebhookEndpointResponse = z.infer<typeof createWebhookEndpointResponse>;
export type WebhookDeliveryItem = z.infer<typeof webhookDeliveryItem>;
export type WebhookDeliveriesResponse = z.infer<typeof webhookDeliveriesResponse>;
export type WebhookPayload = z.infer<typeof webhookPayload>;

// --- 4.10 Console (operators only) ------------------------------------------------------

export const consoleSessionResponse = z.object({
  sessionId: z.uuid(),
  expiresAt: isoTime,
  idleAfterMinutes: z.literal(30),
});
export type ConsoleSessionResponse = z.infer<typeof consoleSessionResponse>;

export const consoleOverviewResponse = z.object({
  workspaces: z.number().int().min(0),
  paymentsToday: z.number().int().min(0),
  waitingKeyRequests: z.number().int().min(0),
  claudeSpendToday: z.strictObject({ minor: minorOrZero, currency: z.literal("USD") }),
});
export type ConsoleOverviewResponse = z.infer<typeof consoleOverviewResponse>;

export const consoleWorkspaceItem = z.object({
  id: z.uuid(),
  name: z.string(),
  audience: audience.nullable(),
  mode: z.enum(["sandbox", "live"]),
  members: z.number().int().min(0),
  createdAt: isoTime,
  paused: z.boolean(),
});
export type ConsoleWorkspaceItem = z.infer<typeof consoleWorkspaceItem>;
export const consoleWorkspacesResponse = page(consoleWorkspaceItem);
export type ConsoleWorkspacesResponse = z.infer<typeof consoleWorkspacesResponse>;

export const consoleAudienceRequest = z.strictObject({ audience, reason: line(500) });

/** Who asked, so you can judge it (rule 40). A public_page request has no workspace yet. */
export const consoleKeyRequestItem = keyRequestItem.extend({
  workspaceId: z.uuid().nullable(),
  contactEmail: z.string().nullable(),
  contactName: z.string().nullable(),
  company: z.string().nullable(),
  framework: z.string().nullable(),
  monthlyPayments: z.enum(MONTHLY_PAYMENT_BANDS).nullable(),
  callbackUrl: z.string().nullable(),
});
export type ConsoleKeyRequestItem = z.infer<typeof consoleKeyRequestItem>;
export const consoleKeyRequestsResponse = page(consoleKeyRequestItem);
export type ConsoleKeyRequestsResponse = z.infer<typeof consoleKeyRequestsResponse>;
export const consoleKeyRequestsQuery = pageQuery.extend({
  status: z.enum(KEY_REQUEST_STATUSES).optional(),
});
/**
 * Approving a request. A request from the public page needs the workspace
 * it belongs to; one asked inside a workspace already has it. Approving
 * never makes a key: an owner or developer makes it and sees it once.
 */
export const consoleApproveRequest = z.strictObject({
  workspaceId: z.uuid().optional(),
  note: line(500).optional(),
});
export const consoleRejectRequest = z.strictObject({ reason: line(500) });

export const consolePlanRequest = z.strictObject({
  monthlyPrice: nairaOrZero,
  perPaymentFee: nairaOrZero,
  reason: line(500),
});
export const consolePlansResponse = z.object({ items: z.array(planResponse) });
export type ConsolePlansResponse = z.infer<typeof consolePlansResponse>;

/**
 * Payments in the console (screen 58, 0045). Counts and states for every
 * workspace; the list shows no amount, no payee name and only a bank
 * account's last 4 digits. Opening one payment needs a reason, which the
 * activity log keeps with the operator's name.
 */
export const CONSOLE_PAYMENT_STAGES = [
  "waiting",
  "moving",
  "paid",
  "stopped",
  "needs_attention",
] as const;
export const consolePaymentCountsQuery = z.strictObject({
  days: z.enum(["1", "7", "30"]).default("7"),
});
export const consolePaymentCountItem = z.object({
  workspaceId: z.uuid(),
  name: z.string(),
  mode: z.enum(["sandbox", "live"]),
  waiting: z.number().int(),
  moving: z.number().int(),
  paid: z.number().int(),
  stopped: z.number().int(),
  needsAttention: z.number().int(),
});
export type ConsolePaymentCountItem = z.infer<typeof consolePaymentCountItem>;
export const consolePaymentCountsResponse = z.object({
  days: z.number().int(),
  items: z.array(consolePaymentCountItem),
});
export type ConsolePaymentCountsResponse = z.infer<typeof consolePaymentCountsResponse>;
export const consolePaymentsQuery = pageQuery.extend({
  workspaceId: z.uuid().optional(),
  stage: z.enum(CONSOLE_PAYMENT_STAGES).optional(),
});
export const consolePaymentItem = z.object({
  id: z.uuid(),
  workspaceId: z.uuid(),
  workspaceName: z.string(),
  mode: z.enum(["sandbox", "live"]),
  status: z.string(),
  stage: z.enum(CONSOLE_PAYMENT_STAGES),
  rail: z.enum(["card", "transfer", "bill"]),
  createdAt: isoTime,
  accountLast4: z.string().nullable(),
});
export type ConsolePaymentItem = z.infer<typeof consolePaymentItem>;
export const consolePaymentsResponse = page(consolePaymentItem);
export type ConsolePaymentsResponse = z.infer<typeof consolePaymentsResponse>;
export const consoleOpenPaymentRequest = z.strictObject({
  reason: z
    .string()
    .trim()
    .min(10, "Say why you are opening this payment, in 10 characters or more.")
    .max(500),
});
export const consoleOpenedPaymentResponse = z.object({
  id: z.uuid(),
  workspaceId: z.uuid(),
  amount,
  rail: z.enum(["card", "transfer", "bill"]),
  payee: z
    .discriminatedUnion("kind", [
      z.object({
        kind: z.literal("bank_account"),
        label: z.string(),
        verifiedName: z.string(),
        bankCode: z.string(),
        accountNumber: z.string(),
      }),
      z.object({
        kind: z.literal("biller"),
        label: z.string(),
        billerId: z.string(),
        customerRef: z.string(),
      }),
    ])
    .nullable(),
  merchant: z.string().nullable(),
});
export type ConsoleOpenedPaymentResponse = z.infer<typeof consoleOpenedPaymentResponse>;

/** Section 5: no bodies, no addresses, no amounts. Kept 30 days. */
export const apiRequestItem = z.object({
  id: z.string(),
  at: isoTime,
  workspaceId: z.uuid().nullable(),
  caller: z.string(),
  method: z.enum(["GET", "POST", "PUT", "PATCH", "DELETE"]),
  path: z.string(),
  status: z.number().int().min(100).max(599),
  errorCode: z.string().nullable(),
  durationMs: z.number().int().min(0),
});
export type ApiRequestItem = z.infer<typeof apiRequestItem>;
export const apiRequestsResponse = page(apiRequestItem);
export type ApiRequestsResponse = z.infer<typeof apiRequestsResponse>;
export const apiRequestsQuery = pageQuery.extend({ workspaceId: z.uuid().optional() });

export const consoleActionItem = z.object({
  id: z.string(),
  at: isoTime,
  action: z.string(),
  targetId: z.string().nullable(),
  details: z.record(z.string(), z.unknown()),
});
export type ConsoleActionItem = z.infer<typeof consoleActionItem>;
export const consoleActionsResponse = page(consoleActionItem);
export type ConsoleActionsResponse = z.infer<typeof consoleActionsResponse>;

// --- 4.10 Console: sandboxes and Claude (screens 35 to 37, unit 32) ---------------------
// The same reads and controls as /v1/admin, behind the console session.

/** US cents, rounded down from the micro-dollars the database counts. */
const usdCents = z.strictObject({ minor: minorOrZero, currency: z.literal("USD") });

export const SANDBOX_REQUEST_STATUSES = ["waiting", "approved", "rejected"] as const;
export const consoleSandboxRequestsQuery = z.strictObject({
  status: z.enum(SANDBOX_REQUEST_STATUSES).default("waiting"),
});
export const consoleSandboxRequestItem = z.object({
  id: z.uuid(),
  email: z.string().nullable(),
  name: z.string(),
  building: z.string(),
  company: z.string().nullable(),
  status: z.enum(SANDBOX_REQUEST_STATUSES),
  note: z.string().nullable(),
  workspaceId: z.uuid().nullable(),
  createdAt: isoTime,
  decidedAt: isoTime.nullable(),
});
export type ConsoleSandboxRequestItem = z.infer<typeof consoleSandboxRequestItem>;
/** Oldest first for waiting requests (rule 7); at most 100, not paged. */
export const consoleSandboxRequestsResponse = z.object({
  items: z.array(consoleSandboxRequestItem),
});
export type ConsoleSandboxRequestsResponse = z.infer<typeof consoleSandboxRequestsResponse>;
export const consoleSandboxApproveResponse = z.object({
  workspaceId: z.uuid(),
  created: z.boolean(),
});
export type ConsoleSandboxApproveResponse = z.infer<typeof consoleSandboxApproveResponse>;
export const consoleSandboxRejectRequest = z.strictObject({ note: line(500).optional() });

export const consoleSandboxItem = z.object({
  workspaceId: z.uuid(),
  name: z.string(),
  ownerEmail: z.string().nullable(),
  createdAt: isoTime,
  status: z.enum(["active", "paused", "removed"]),
  dailyLimit: z.number().int().min(0),
  paymentsToday: z.number().int().min(0),
  paymentsMonth: z.number().int().min(0),
  claudeCallsMonth: z.number().int().min(0),
  claudeSpendMonth: usdCents,
  lastActivityAt: isoTime.nullable(),
});
export type ConsoleSandboxItem = z.infer<typeof consoleSandboxItem>;
export const consoleSandboxesResponse = z.object({ items: z.array(consoleSandboxItem) });
export type ConsoleSandboxesResponse = z.infer<typeof consoleSandboxesResponse>;
export const consoleSandboxLimitRequest = z.strictObject({
  dailyLimit: z.number().int().min(1).max(500),
});

export const consoleClaudeResponse = z.object({
  checksEnabled: z.boolean(),
  monthlyLimit: usdCents,
  spendMonth: usdCents,
  sandboxSpendMonth: usdCents,
  callsToday: z.number().int().min(0),
  callsMonth: z.number().int().min(0),
  inputTokensMonth: z.number().int().min(0),
  outputTokensMonth: z.number().int().min(0),
});
export type ConsoleClaudeResponse = z.infer<typeof consoleClaudeResponse>;
/** At least one of the two. The limit is $0 to $10,000 a month. */
export const consoleClaudeRequest = z
  .strictObject({
    monthlyLimit: usdCents.optional(),
    checksEnabled: z.boolean().optional(),
  })
  .refine((b) => b.monthlyLimit !== undefined || b.checksEnabled !== undefined, {
    message: "send monthlyLimit, checksEnabled or both",
  });

// --- Repeating payments (migration 0042; the 15 rules approved 18 December) ---

/** How a repeating payment ends (rule 2). */
const repeatEnds = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("never") }),
  z.strictObject({ kind: z.literal("on_date"), on: isoDay }),
  z.strictObject({ kind: z.literal("after_count"), count: z.number().int().min(1).max(1000) }),
]);
export type RepeatEndsWire = z.infer<typeof repeatEnds>;

/**
 * What repeats (rule 1): a transfer to a saved bank payee, or a bill to a
 * saved biller. `upTo` is only for bills that vary: the usual amount is
 * `amount`, and a date above `upTo` waits for a person (rule 5). Naira only
 * (rule 13).
 */
export const repeatingTermsInput = z.strictObject({
  kind: z.enum(["transfer", "bill"]),
  payeeId: z.uuid(),
  amount: naira,
  upTo: naira.optional(),
  every: z.enum(["week", "month", "year"]),
  startsOn: isoDay,
  ends: repeatEnds,
});
export type RepeatingTermsInput = z.infer<typeof repeatingTermsInput>;

/**
 * The bank's name for the payee, as the owner read it and said yes to (unit
 * 68, rule 2). With a sign-in in the last 15 minutes, a payee added today can
 * be paid without its 24-hour wait. Left out: the payee waits.
 */
const confirmPayeeName = z.string().min(1).max(100).optional();

export const createRepeatingRequest = z.strictObject({
  name: line(60),
  terms: repeatingTermsInput,
  confirmPayeeName,
});
export const changeRepeatingRequest = z.strictObject({
  terms: repeatingTermsInput,
  confirmPayeeName,
});
export const answerRepeatingRequest = z.strictObject({
  answer: z.enum(["approve", "decline"]),
});
export const repeatingDateAmountRequest = z.strictObject({ dueOn: isoDay, amount: naira });
export const resumeRepeatingRequest = z.strictObject({
  /** Needed after a bank detail change (rule 10). */
  confirmBankDetails: z.boolean().optional(),
});

export const repeatingTerms = z.object({
  id: z.uuid(),
  version: z.number().int().min(1),
  kind: z.enum(["transfer", "bill"]),
  payeeId: z.uuid(),
  amount: naira,
  upTo: naira.nullable(),
  every: z.enum(["week", "month", "year"]),
  startsOn: isoDay,
  ends: repeatEnds,
  state: z.enum(["awaiting_approval", "approved", "declined", "replaced"]),
  proposedBy: z.uuid(),
  createdAt: isoTime,
  decidedAt: isoTime.nullable(),
  answers: z.array(
    z.object({
      userId: z.uuid(),
      step: z.union([z.literal(1), z.literal(2)]),
      answer: z.enum(["approve", "decline"]),
    }),
  ),
});
export type RepeatingTermsWire = z.infer<typeof repeatingTerms>;

export const REPEATING_STATUSES = [
  "awaiting_approval",
  "active",
  "paused",
  "stopped",
  "ended",
  "declined",
] as const;

/** Hard limits an owner can pass for one repeating date (unit 61). */
export const PASSABLE_LIMITS = [
  "single_payment_cap",
  "period_budget",
  "velocity",
  "time_window",
  /** Above the most the owner approved for one date (unit 68). */
  "approval_threshold",
] as const;
export type PassableLimitName = (typeof PASSABLE_LIMITS)[number];

export const repeatingItem = z.object({
  id: z.uuid(),
  name: z.string(),
  status: z.enum(REPEATING_STATUSES),
  /** Set while paused: by a person, after 3 failures in a row, or for new bank details. */
  pauseReason: z.enum(["person", "failures", "bank_change"]).nullable(),
  paidCount: z.number().int().min(0),
  failuresInRow: z.number().int().min(0).max(3),
  createdBy: z.uuid(),
  createdAt: isoTime,
  endedAt: isoTime.nullable(),
  payee: z
    .object({
      id: z.uuid(),
      name: z.string(),
      kind: z.enum(["bank_account", "biller"]),
      status: z.enum(["cooling_off", "active", "disabled"]),
    })
    .nullable(),
  /** What runs now. Null until the first terms are approved. */
  current: repeatingTerms.nullable(),
  /** New terms waiting for approval; the current ones run meanwhile (rule 3). */
  pending: repeatingTerms.nullable(),
  /** The next payment while it runs; null when nothing is due. */
  next: z
    .object({
      dueOn: isoDay,
      amount: naira,
      /** Above its "up to" amount, so that date waits for a person (rule 5). */
      overCeiling: z.boolean(),
    })
    .nullable(),
  /** Amounts set for coming dates of a bill that varies, soonest first. */
  dateAmounts: z.array(z.object({ dueOn: isoDay, amount: naira, setBy: z.uuid() })),
  /**
   * Unit 61: the coming date a hard limit would stop, or null. `upcoming` is
   * the 3-day warning; `held` means the date waits for an owner and is
   * declined at `declinesAt`. An owner can pass these limits for this one date.
   */
  limitCheck: z
    .object({
      dueOn: isoDay,
      state: z.enum(["upcoming", "held"]),
      limits: z.array(z.enum(PASSABLE_LIMITS)),
      passed: z.array(z.enum(PASSABLE_LIMITS)),
      passedBy: z.uuid().nullable(),
      heldSince: isoTime.nullable(),
      declinesAt: isoTime.nullable(),
    })
    .nullable(),
});
export type RepeatingItem = z.infer<typeof repeatingItem>;
export const repeatingResponse = z.object({ items: z.array(repeatingItem) });
export type RepeatingResponse = z.infer<typeof repeatingResponse>;
/** After setup or a change: `approved` is false while it waits for a person. */
export const repeatingSavedResponse = z.object({ item: repeatingItem, approved: z.boolean() });
export type RepeatingSavedResponse = z.infer<typeof repeatingSavedResponse>;
export const repeatingDateAmountResponse = z.object({
  item: repeatingItem,
  overCeiling: z.boolean(),
});
export type RepeatingDateAmountResponse = z.infer<typeof repeatingDateAmountResponse>;

// --- Branches, suppliers and bills (ADR 0021, unit 64) ------------------------

export const branchItem = z.object({
  id: z.uuid(),
  name: z.string(),
  createdAt: isoTime,
  closedAt: isoTime.nullable(),
});
export type BranchItem = z.infer<typeof branchItem>;
export const branchesResponse = z.object({ items: z.array(branchItem) });
export type BranchesResponse = z.infer<typeof branchesResponse>;
export const createBranchRequest = z.strictObject({ name: line(60) });

/** Where a supplier stands with the owner (rules 6 and 9). */
export const SUPPLIER_STANDINGS = [
  "needs_yes",
  "approved",
  "new_bank_details",
  "payee_removed",
  "stopped",
] as const;

export const supplierItem = z.object({
  id: z.uuid(),
  name: z.string(),
  /** Its account now. An owner sends this id back with a yes. */
  payeeId: z.uuid(),
  bankCode: z.string(),
  accountLast4: z.string(),
  verifiedName: z.string(),
  standing: z.enum(SUPPLIER_STANDINGS),
  /** The most to pay in a week without asking, from the newest yes. Zero: always ask. */
  weeklyAllowance: nairaOrZero.nullable(),
  approvedBy: z.uuid().nullable(),
  approvedAt: isoTime.nullable(),
  addedBy: z.uuid(),
  createdAt: isoTime,
  stoppedAt: isoTime.nullable(),
});
export type SupplierItem = z.infer<typeof supplierItem>;
export const suppliersResponse = z.object({ items: z.array(supplierItem) });
export type SuppliersResponse = z.infer<typeof suppliersResponse>;

/** Without `weeklyAllowance` it is a suggestion. Only an owner may send one. */
export const createSupplierRequest = z.strictObject({
  payeeId: z.uuid(),
  weeklyAllowance: nairaOrZero.optional(),
  /** Only with an allowance: a suggestion confirms nothing. */
  confirmPayeeName,
});
/** An owner's yes, naming the account they were shown. */
export const approveSupplierRequest = z.strictObject({
  payeeId: z.uuid(),
  weeklyAllowance: nairaOrZero,
  confirmPayeeName,
});

/** Why a bill will wait for a person (rules 7, 8, 9 and 11). */
export const BILL_ASK_REASONS = [
  "supplier_needs_yes",
  "new_bank_details",
  "payee_removed",
  "supplier_stopped",
  "may_be_repeat",
  "over_week",
  "above_ask_line",
] as const;

export const SUPPLIER_BILL_STATUSES = ["open", "paid", "declined", "cancelled"] as const;

/** What stops an open bill, once the supplier agent has looked (unit 65). */
export const BILL_WAITS = [
  "supplier_needs_yes",
  "new_bank_details",
  "payee_removed",
  "supplier_stopped",
  "limit",
  "rules",
  "blocked",
  "daily_limit",
  "no_answer",
  "bank_error",
  "bank_refused",
  "returned",
] as const;

export const supplierBillItem = z.object({
  id: z.uuid(),
  supplier: z.object({ id: z.uuid(), name: z.string() }),
  branch: z.object({ id: z.uuid(), name: z.string() }).nullable(),
  amount: naira,
  dueOn: isoDay,
  invoiceNumber: z.string().nullable(),
  status: z.enum(SUPPLIER_BILL_STATUSES),
  /** Null while nothing stops it, or before the agent has looked. */
  waitingFor: z.enum(BILL_WAITS).nullable(),
  /** Its latest payment: open GET /v1/intents/{id} or its receipt for the rest. */
  payment: z.object({ id: z.uuid(), status: z.enum(INTENT_STATUSES) }).nullable(),
  /** Once paid: why, in one sentence made from what was recorded. */
  why: z.string().nullable(),
  /** The regular bill that made it. */
  regularId: z.uuid().nullable(),
  /** A bill this one looks like, so it always asks (rule 11). */
  repeatOf: z.uuid().nullable(),
  /** The cancelled bill this one corrects (rule 14). */
  replaces: z.uuid().nullable(),
  recordedBy: z.uuid(),
  createdAt: isoTime,
  cancelledBy: z.uuid().nullable(),
  cancelledAt: isoTime.nullable(),
  /** When it was paid or declined. */
  closedAt: isoTime.nullable(),
  /**
   * What the rules say about it today. `askBecause` is empty when it fits the
   * supplier's week. Null once the bill is closed.
   */
  plan: z
    .object({
      payOn: isoDay,
      askBecause: z.array(z.enum(BILL_ASK_REASONS)),
      leftInWeek: nairaOrZero,
    })
    .nullable(),
});
export type SupplierBillItem = z.infer<typeof supplierBillItem>;
export const supplierBillsQuery = z.strictObject({
  status: z.enum(SUPPLIER_BILL_STATUSES).default("open"),
});
export const supplierBillsResponse = z.object({ items: z.array(supplierBillItem) });
export type SupplierBillsResponse = z.infer<typeof supplierBillsResponse>;

/** Sent with an Idempotency-Key. `replaces` cancels that open bill in the same step. */
export const createSupplierBillRequest = z.strictObject({
  supplierId: z.uuid(),
  branchId: z.uuid().optional(),
  amount: naira,
  dueOn: isoDay,
  invoiceNumber: line(60).optional(),
  replaces: z.uuid().optional(),
});
export type CreateSupplierBillRequest = z.infer<typeof createSupplierBillRequest>;

/** A bill that comes every week or month (rule 13). */
export const regularBillItem = z.object({
  id: z.uuid(),
  supplier: z.object({ id: z.uuid(), name: z.string() }),
  branch: z.object({ id: z.uuid(), name: z.string() }).nullable(),
  /** Null: the amount changes, so a person gives it each time. */
  amount: naira.nullable(),
  every: z.enum(["week", "month"]),
  firstDue: isoDay,
  /** The next date it makes a bill for. Null once stopped. */
  nextDue: isoDay.nullable(),
  setBy: z.uuid(),
  createdAt: isoTime,
  stoppedAt: isoTime.nullable(),
});
export type RegularBillItem = z.infer<typeof regularBillItem>;
export const regularBillsResponse = z.object({ items: z.array(regularBillItem) });
export type RegularBillsResponse = z.infer<typeof regularBillsResponse>;
/** Sent with an Idempotency-Key. */
export const createRegularBillRequest = z.strictObject({
  supplierId: z.uuid(),
  branchId: z.uuid().optional(),
  amount: naira.optional(),
  every: z.enum(["week", "month"]),
  firstDue: isoDay,
});
/** This date's figure. Sent with an Idempotency-Key; it becomes the bill. */
export const regularFigureRequest = z.strictObject({
  dueOn: isoDay,
  amount: naira,
  invoiceNumber: line(60).optional(),
});

// --- Agents connect with OAuth (ADR 0019 (a), unit 60) ------------------------

export const OAUTH_SCOPES = ["payments:create", "receipts:read"] as const;

/** GET /v1/oauth/requests/{id}: what the consent screen shows (rule 9). */
export const oauthConsentResponse = z.object({
  requestId: z.uuid(),
  /** As the app named itself when it registered: a claim, not a checked fact. */
  clientName: z.string(),
  /** Where the person is sent back: the one thing they can check. */
  redirectHost: z.string(),
  /** It goes back to this computer, so the name can't be checked at all. */
  loopback: z.boolean(),
  scopes: z.array(z.enum(OAUTH_SCOPES)),
  expiresAt: isoTime,
  workspaces: z.array(
    z.object({
      id: z.uuid(),
      name: z.string(),
      kind: z.enum(["sandbox", "live"]),
      usable: z.boolean(),
    }),
  ),
  /** The starting limits, in US cents. */
  defaults: z.object({ monthlyBudget: amount, paymentCap: amount }),
});
export type OAuthConsentResponse = z.infer<typeof oauthConsentResponse>;

const dollars = amount.refine((a) => a.currency === "USD", "in US dollars");

/** POST /v1/oauth/requests/{id}/approve. */
export const oauthApproveRequest = z.strictObject({
  workspaceId: z.uuid(),
  monthlyBudget: dollars,
  paymentCap: dollars,
});

/** Both answers send the browser back to the app. */
export const oauthRedirectResponse = z.object({ redirectTo: z.url() });
export type OAuthRedirectResponse = z.infer<typeof oauthRedirectResponse>;
