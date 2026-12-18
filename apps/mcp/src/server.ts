/**
 * The Àṣẹ MCP server (ADR 0012): six tools over the REST API, with the
 * agent's key. It holds no database and no secret but that key.
 *
 * Every answer is plain text an agent can act on. Amounts are shown as
 * money ("$20.00") here, at the edge, and travel as minor units below it.
 */
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import {
  agentPayeesResponse,
  budgetResponse,
  checkoutResponse,
  intentResponse,
  type IntentResponse,
} from "@ase/contracts";
import { z } from "zod";
import { apiClient, type ApiResult, type FetchLike } from "./api-client.js";
import { formatMoney, toMinor } from "./money-text.js";
import { checkEntry, type WireEntry, type WireKey } from "./verify-receipt.js";

export interface AseMcpOptions {
  readonly apiUrl: string;
  readonly agentKey: string;
  readonly fetch?: FetchLike;
  /** How long request_spend waits for a decision and a card (ADR 0012, Q4). */
  readonly waitMs?: number;
  readonly pollMs?: number;
  readonly sleep?: (ms: number) => Promise<void>;
}

export const SERVER_NAME = "ase";
export const SERVER_VERSION = "0.11.0";

const REF = /^[A-Za-z0-9_.:-]{1,64}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const text = (body: string, isError = false): CallToolResult => ({
  content: [{ type: "text", text: body }],
  ...(isError ? { isError: true } : {}),
});

function apiError(r: Extract<ApiResult, { ok: false }>): CallToolResult {
  const lines = [`Àṣẹ refused (${r.code}): ${r.message}`];
  if (r.code === "idempotency_key_reused") {
    lines.push(
      "This requestRef was already used for a different request. Use a new requestRef only for a genuinely new purchase.",
    );
  }
  if (Array.isArray(r.details)) {
    for (const d of r.details as { path?: unknown; message?: unknown }[]) {
      lines.push(`- ${String(d.path)}: ${String(d.message)}`);
    }
  }
  return text(lines.join("\n"), true);
}

const reasonsOf = (i: IntentResponse): string[] =>
  (i.decision?.checks ?? [])
    .filter((c) => c.outcome !== "pass")
    .map((c) => `- ${c.rule} (${c.outcome}): ${c.message}`);

/** The intent, in words an agent can act on. */
export function describeIntent(i: IntentResponse): string {
  const what =
    i.rail === "card"
      ? `${formatMoney(i.amount.minor, i.amount.currency)} card for ${i.merchant ?? "?"}`
      : `${formatMoney(i.amount.minor, i.amount.currency)} ${i.rail} to payee ${i.payeeId ?? "?"}`;
  const head = `Intent ${i.id}: ${what}. Status: ${i.status}.`;
  const reasons = reasonsOf(i);
  switch (i.status) {
    case "submitted":
    case "evaluating":
      return `${head}\nStill being decided. Call get_intent_status with this intentId in a few seconds.`;
    case "blocked":
      return [
        head,
        "Blocked. This request is refused and will stay refused:",
        ...reasons,
        "Do not rephrase and retry. Tell the person what was refused and why.",
      ].join("\n");
    case "awaiting_approval":
      return [
        head,
        "Held for a person to approve. Reasons:",
        ...reasons,
        "Do not retry or rephrase. Tell the person it is waiting for their approval, then check later with get_intent_status.",
      ].join("\n");
    case "rejected":
      return i.failure?.code === "rejected_by_person"
        ? `${head}\nA person rejected it. Their reason, in their words: "${i.failure.message}"\nDo not retry. Tell the person you understood.`
        : `${head}\nA person rejected it. Do not retry.`;
    case "expired":
      return `${head}\nNobody approved or rejected it within 24 hours, so it expired. Ask the person before trying again.`;
    case "approved":
    case "funding":
      return `${head}\nApproved; the ${i.rail === "card" ? "card is being issued" : "payment is starting"}. Call get_intent_status in a few seconds.`;
    case "card_issued": {
      const c = i.card;
      const card =
        c === null || c === undefined
          ? "A single-use card is ready."
          : `A single-use card ending ${c.last4} is ready, for ${c.merchant} only, up to ${formatMoney(c.limit.minor, c.limit.currency)}, until ${c.expiresAt}.`;
      return `${head}\n${card}\nNext: call pay_checkout with this intentId and the merchant's order or invoice number. You never need the card number.`;
    }
    case "sending":
    case "confirming":
      return `${head}\nThe payment is on its way. Check again later with get_intent_status.`;
    case "settled":
      return `${head}\nPaid and settled. get_receipt returns the signed receipt.`;
    case "voided":
      return `${head}\nThe card was never charged and the hold was released.`;
    case "failed":
      return `${head}\nThe payment failed and no money moved. Tell the person.`;
    case "needs_attention":
      return `${head}\nSomething needs a person to look at it. Tell the person; do not pay again.`;
  }
}

/** Waiting stops at a decision, except that an approved card waits for the card itself. */
const STILL_WORKING = new Set(["submitted", "evaluating", "approved", "funding"]);

export function createAseMcpServer(options: AseMcpOptions): McpServer {
  const api = apiClient({
    apiUrl: options.apiUrl,
    agentKey: options.agentKey,
    ...(options.fetch === undefined ? {} : { fetch: options.fetch }),
  });
  const waitMs = options.waitMs ?? 8_000;
  const pollMs = options.pollMs ?? 500;
  const sleep = options.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));

  const readIntent = async (id: string): Promise<IntentResponse | CallToolResult> => {
    const r = await api.get(`/v1/intents/${id}`);
    if (!r.ok) return apiError(r);
    const parsed = intentResponse.safeParse(r.body);
    return parsed.success ? parsed.data : text("The API answered with an unexpected shape.", true);
  };
  const isResult = (x: IntentResponse | CallToolResult): x is CallToolResult => "content" in x;

  const server = new McpServer({ name: SERVER_NAME, version: SERVER_VERSION });

  server.registerTool(
    "request_spend",
    {
      title: "Ask to spend",
      description: [
        "Ask Àṣẹ for permission to spend under your mandate. Card payments get a single-use card locked to one merchant and amount; transfers and bills go only to a saved payee from list_payees.",
        "State the real task you are doing and the real reason for this payment. Both are checked against your mandate's purpose, and that check can only make a decision stricter, never approve what the rules block.",
        "requestRef names this one purchase (for example vercel-pro-2026-12). If a call fails or times out, retry with the SAME requestRef and the same details: it can never pay twice. Use a new requestRef only for a new purchase.",
        "If the answer is blocked or held for a person, that is final for this request: tell the person, and do not rephrase and retry.",
        "There is no field for bank details: you cannot send money to an account that an owner has not saved.",
      ].join(" "),
      inputSchema: {
        requestRef: z
          .string()
          .regex(REF)
          .describe("Your name for this purchase: 1-64 letters, digits, _ . : -"),
        rail: z
          .enum(["card", "transfer", "bill"])
          .describe("card: a dollar card for a merchant; transfer or bill: naira to a saved payee"),
        amount: z.string().describe('The amount as a decimal, e.g. "20.00"'),
        currency: z.enum(["USD", "NGN"]).describe("USD for cards, NGN for transfers and bills"),
        merchant: z
          .string()
          .max(253)
          .optional()
          .describe("Cards only: the merchant's domain, e.g. vercel.com"),
        payeeId: z.string().optional().describe("Transfers and bills only: an id from list_payees"),
        task: z.string().min(1).max(1000).describe("What you are doing, in a sentence"),
        reason: z.string().min(1).max(1000).describe("Why this payment is needed for that task"),
      },
      annotations: {
        readOnlyHint: false,
        idempotentHint: true,
        destructiveHint: false,
        openWorldHint: false,
      },
    },
    async (args) => {
      const minor = toMinor(args.amount);
      if (minor === null) {
        return text(
          'amount must be a positive decimal with at most 2 decimal places, e.g. "20.00".',
          true,
        );
      }
      const body =
        args.rail === "card"
          ? {
              rail: "card",
              amount: { minor, currency: args.currency },
              merchant: args.merchant ?? "",
              task: args.task,
              reason: args.reason,
            }
          : {
              rail: args.rail,
              amount: { minor, currency: args.currency },
              payeeId: args.payeeId ?? "",
              task: args.task,
              reason: args.reason,
            };
      const r = await api.post("/v1/intents", body, `mcp:${args.requestRef}`);
      if (!r.ok) return apiError(r);
      const first = intentResponse.safeParse(r.body);
      if (!first.success) return text("The API answered with an unexpected shape.", true);
      let intent: IntentResponse = first.data;
      // Wait for the decision and, when approved, the card (ADR 0012, Q4).
      for (let waited = 0; STILL_WORKING.has(intent.status) && waited < waitMs; waited += pollMs) {
        await sleep(pollMs);
        const next = await readIntent(intent.id);
        if (isResult(next)) return next;
        intent = next;
      }
      return text(describeIntent(intent));
    },
  );

  server.registerTool(
    "get_intent_status",
    {
      title: "Check a spend request",
      description:
        "The current status of one of your spend requests, with the reasons for its decision and, for a card, the last 4 digits once it is issued.",
      inputSchema: {
        intentId: z.string().regex(UUID).describe("The intent id from request_spend"),
      },
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async ({ intentId }) => {
      const i = await readIntent(intentId);
      return isResult(i) ? i : text(describeIntent(i));
    },
  );

  server.registerTool(
    "pay_checkout",
    {
      title: "Pay a merchant's checkout",
      description: [
        "Pay an approved card intent at the merchant's registered checkout. Àṣẹ sends the single-use card to the merchant itself: you never see or need the card number, and you cannot choose where it is sent.",
        "orderRef is the merchant's order or invoice number, from the person or the invoice.",
        "Safe to retry: once a charge is approved, nothing is sent again.",
      ].join(" "),
      inputSchema: {
        intentId: z.string().regex(UUID).describe("The approved card intent"),
        orderRef: z
          .string()
          .regex(REF)
          .describe("The merchant's order or invoice number, e.g. INV-2026-12"),
      },
      annotations: {
        readOnlyHint: false,
        idempotentHint: true,
        destructiveHint: false,
        openWorldHint: true,
      },
    },
    async ({ intentId, orderRef }) => {
      const r = await api.post(
        `/v1/intents/${intentId}/checkout`,
        { orderRef },
        `mcp:checkout:${intentId}`,
      );
      if (!r.ok) return apiError(r);
      const parsed = checkoutResponse.safeParse(r.body);
      if (!parsed.success) return text("The API answered with an unexpected shape.", true);
      const c = parsed.data;
      switch (c.status) {
        case "paid":
          return text(
            `Paid. The merchant accepted the card (merchant reference ${c.merchantRef ?? "none"}). The payment settles when the merchant captures it; get_intent_status shows when, and get_receipt then returns the signed receipt.`,
          );
        case "already_paid":
          return text(
            "Already paid: a charge on this card was approved before, so nothing was sent again.",
          );
        case "declined":
          return text(
            `Declined (${c.reason ?? "no reason given"}). Nothing was paid. Tell the person; do not try another way to pay.`,
            true,
          );
        case "unknown":
          return text(
            "No clear answer from the merchant. Do not pay again: check get_intent_status in a minute. The card itself refuses a second charge.",
            true,
          );
      }
    },
  );

  server.registerTool(
    "list_payees",
    {
      title: "List payees you may pay",
      description:
        "The saved payees your mandate lets you pay by transfer or bill, with the last 4 digits only. A payee still in its cooling-off period cannot be paid yet. Transfers and bills can only go to these.",
      inputSchema: {},
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async () => {
      const r = await api.get("/v1/payees");
      if (!r.ok) return apiError(r);
      const parsed = agentPayeesResponse.safeParse(r.body);
      if (!parsed.success) return text("The API answered with an unexpected shape.", true);
      const { payees } = parsed.data;
      if (payees.length === 0)
        return text(
          "Your mandate allows no saved payees. Cards to allowed merchants may still be possible: see check_budget.",
        );
      return text(
        payees
          .map(
            (p) =>
              `- ${p.label} (id ${p.id}): ${p.rail} to ${p.institution} ending ${p.last4}${p.tags.length > 0 ? `, tags ${p.tags.join(", ")}` : ""}. ${p.usableNow ? "Can be paid now." : `Cooling off until ${p.activeFrom}: cannot be paid yet.`}`,
          )
          .join("\n"),
      );
    },
  );

  server.registerTool(
    "check_budget",
    {
      title: "Check your budget",
      description:
        "Your mandate's budget for this period, what is already committed, what is waiting for a person, and what is left; plus the single-payment cap and the amount above which a person must approve. Read live. If you have rules in both naira and dollars, say which currency.",
      inputSchema: {
        currency: z
          .enum(["NGN", "USD"])
          .optional()
          .describe("NGN or USD. Needed only if you have rules in both."),
      },
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async ({ currency }) => {
      const r = await api.get(
        currency === undefined ? "/v1/budget" : `/v1/budget?currency=${currency}`,
      );
      if (!r.ok) return apiError(r);
      const parsed = budgetResponse.safeParse(r.body);
      if (!parsed.success) return text("The API answered with an unexpected shape.", true);
      const b = parsed.data;
      const m = (x: { minor: string; currency: string }) => formatMoney(x.minor, x.currency);
      return text(
        [
          `Mandate version ${b.mandateVersion}${b.active ? "" : " (not active now)"}, per ${b.period}, ${b.periodStart} to ${b.periodEnd}.`,
          `Budget ${m(b.budget)}; committed ${m(b.committed)}; waiting for a person ${m(b.awaitingApproval)}; left ${m(b.remaining)}.`,
          `Each payment at most ${m(b.singlePaymentCap)}; above ${m(b.approvalThreshold)} a person must approve.`,
        ].join("\n"),
      );
    },
  );

  server.registerTool(
    "get_receipt",
    {
      title: "Get the signed receipt",
      description:
        "The signed, hash-chained receipt for one of your intents. This server recomputes each entry's hash and checks its Ed25519 signature before answering, and says exactly what failed if anything does.",
      inputSchema: { intentId: z.string().regex(UUID).describe("The intent id") },
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async ({ intentId }) => {
      const r = await api.get(`/v1/receipts/${intentId}`);
      if (!r.ok) {
        return r.code === "not_found"
          ? text(
              "No receipt yet. Receipts are sealed a moment after each change; try again shortly.",
            )
          : apiError(r);
      }
      const view = r.body as { entries?: (WireEntry & { body?: unknown })[]; keys?: WireKey[] };
      const entries = view.entries ?? [];
      const keys = view.keys ?? [];
      const checks = entries.map((e) => checkEntry(e, keys));
      const bad = checks.filter((c) => !c.ok);
      const lines = [
        bad.length === 0
          ? `Receipt for ${intentId}: ${entries.length} ${entries.length === 1 ? "entry" : "entries"}, every hash and Ed25519 signature verified.`
          : `Receipt for ${intentId}: VERIFICATION FAILED for ${bad.length} of ${entries.length} entries. Do not rely on it; tell the person.`,
        ...checks.map((c) =>
          c.ok ? `- entry ${c.seq}: verified` : `- entry ${c.seq}: ${c.problem}`,
        ),
        "",
        ...entries.map((e) => `Entry ${e.seq} (${e.kind}), key ${e.keyId}:\n${e.canonical}`),
      ];
      return text(lines.join("\n"), bad.length > 0);
    },
  );

  return server;
}
