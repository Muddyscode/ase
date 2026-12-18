/**
 * POST /v1/intents and GET /v1/intents/:id (ADR 0006).
 *
 * Order of checks on POST, cheapest and least revealing first: who is
 * asking, what they sent, then the one transaction that decides.
 */
import { createHash } from "node:crypto";
import {
  checkoutRequest,
  idempotencyKey,
  submitIntentRequest,
  type CheckoutResponse,
} from "@ase/contracts";
import { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import { agentAuth, requireScope, type AgentEnv } from "../auth.js";
import { canonicalJson } from "../canonical-json.js";
import type { ApiDeps } from "../deps.js";
import { fail } from "../http.js";
import { toWire } from "../wire.js";

export const MAX_BODY_BYTES = 16 * 1024;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

type Env = AgentEnv;

export function intentRoutes(deps: ApiDeps): Hono<Env> {
  const app = new Hono<Env>();

  app.use("*", agentAuth(deps));
  // Asking, reading an intent and checkout all belong to paying (4.1).
  app.use("*", requireScope("payments:create"));

  app.post(
    "/",
    bodyLimit({
      maxSize: MAX_BODY_BYTES,
      onError: (c) =>
        fail(c, 413, "payload_too_large", `The body must be at most ${MAX_BODY_BYTES} bytes.`),
    }),
    async (c) => {
      const type = c.req.header("content-type") ?? "";
      if (!/^application\/json\s*(;|$)/i.test(type)) {
        return fail(c, 415, "unsupported_media_type", "Send the body as application/json.");
      }

      const rawKey = c.req.header("idempotency-key");
      if (rawKey === undefined) {
        return fail(
          c,
          400,
          "idempotency_key_required",
          "Send an Idempotency-Key header so a retry can never pay twice.",
        );
      }
      const key = idempotencyKey.safeParse(rawKey);
      if (!key.success) {
        return fail(
          c,
          400,
          "validation_failed",
          "Idempotency-Key must be 1 to 255 printable ASCII characters.",
          [{ path: "Idempotency-Key", message: "1 to 255 printable ASCII characters" }],
        );
      }

      let json: unknown;
      try {
        json = JSON.parse(await c.req.text());
      } catch {
        return fail(c, 400, "validation_failed", "The body is not valid JSON.");
      }
      const parsed = submitIntentRequest.safeParse(json);
      if (!parsed.success) {
        return fail(
          c,
          400,
          "validation_failed",
          "The request does not match the schema.",
          parsed.error.issues.map((i) => ({ path: i.path.join("."), message: i.message })),
        );
      }

      const body = parsed.data;
      const agent = c.get("agent");
      const result = await deps.submit({
        agent,
        key: agent.key,
        idempotencyKey: key.data,
        requestHash: createHash("sha256").update(canonicalJson(body), "utf8").digest("hex"),
        rail: body.rail,
        amountMinor: BigInt(body.amount.minor),
        currency: body.amount.currency,
        merchant: body.rail === "card" ? body.merchant : null,
        payeeId: body.rail === "card" ? null : body.payeeId,
        task: body.task,
        reason: body.reason,
      });

      switch (result.kind) {
        case "created":
          return c.json(toWire(result.intent), 201);
        case "replayed":
          c.header("Idempotent-Replayed", "true");
          return c.json(toWire(result.intent), 201);
        case "evaluating":
          // The first request with this key is still being decided (ADR 0007,
          // 2.6). Poll GET /v1/intents/:id, or retry this request.
          c.header("Idempotent-Replayed", "true");
          c.header("Retry-After", "1");
          return c.json(toWire(result.intent), 202);
        case "daily_limit":
          // Rule 14 (ADR 0015): a sandbox's intents per UTC day.
          c.header("Retry-After", String(secondsToUtcMidnight()));
          return fail(
            c,
            429,
            "rate_limited",
            `This sandbox has made its ${result.limit} intents for today. It can ask again after midnight UTC.`,
            { limit: result.limit },
          );
        case "key_limit":
          // ADR 0018, 4.1: above one of the key's limits, the intent is
          // refused before the engine and nothing is recorded.
          return fail(
            c,
            422,
            "key_limit_exceeded",
            result.window === "payment"
              ? "This payment is above the per-payment limit set on this API key."
              : "This payment would take this API key above its limit for today (Lagos time).",
            {
              window: result.window,
              limit: { minor: result.limitMinor.toString(), currency: "NGN" },
              amount: { minor: result.amountMinor.toString(), currency: "NGN" },
            },
          );
        case "key_reused":
          return fail(
            c,
            422,
            "idempotency_key_reused",
            "This Idempotency-Key was already used with a different body. Use a new key for a new payment.",
          );
      }
    },
  );

  app.get("/:id", async (c) => {
    const id = c.req.param("id");
    const agent = c.get("agent");
    const intent = UUID.test(id) ? await deps.getIntent(agent, id.toLowerCase()) : null;
    if (intent === null) return fail(c, 404, "not_found", "No such intent for this agent.");
    // The card, once issued: last 4 only (ADR 0012).
    const card = intent.rail === "card" ? await deps.getCard(agent, intent.id) : null;
    // Why it ended without paying, if it did: a person's reason, or expiry (ADR 0013).
    const failure = await deps.member.store.inWorkspace(agent.workspaceId, (tx) =>
      tx.failure(intent.id),
    );
    return c.json(
      {
        ...toWire(intent),
        card:
          card === null
            ? null
            : {
                last4: card.last4,
                merchant: card.merchant,
                limit: { minor: card.limitMinor.toString(), currency: "USD" as const },
                status: card.status,
                expiresAt: new Date(card.expiresAt).toISOString(),
              },
        failure: failure === null ? null : { code: failure.code, message: failure.message },
      },
      200,
    );
  });

  // Àṣẹ posts the card to the merchant's registered checkout; the agent
  // never sees it and never chooses where it goes (ADR 0012, 2.2). Safe to
  // repeat: once a charge is approved, nothing is posted again.
  app.post(
    "/:id/checkout",
    bodyLimit({
      maxSize: 1024,
      onError: (c) => fail(c, 413, "payload_too_large", "The body must be at most 1024 bytes."),
    }),
    async (c) => {
      const id = c.req.param("id");
      if (!UUID.test(id)) return fail(c, 404, "not_found", "No such intent for this agent.");
      let json: unknown;
      try {
        json = JSON.parse(await c.req.text());
      } catch {
        return fail(c, 400, "validation_failed", "The body is not valid JSON.");
      }
      const parsed = checkoutRequest.safeParse(json);
      if (!parsed.success) {
        return fail(
          c,
          400,
          "validation_failed",
          "The request does not match the schema.",
          parsed.error.issues.map((i) => ({ path: i.path.join("."), message: i.message })),
        );
      }
      const intentId = id.toLowerCase();
      const out = await deps.payCheckout(c.get("agent"), intentId, parsed.data.orderRef);
      const answer = (
        status: CheckoutResponse["status"],
        reason: string | null = null,
        merchantRef: string | null = null,
      ) => c.json<CheckoutResponse>({ intentId, status, reason, merchantRef }, 200);
      switch (out.kind) {
        case "not_found":
          return fail(c, 404, "not_found", "No such intent for this agent.");
        case "not_card":
          return fail(c, 409, "intent_not_payable", "Only card intents are paid at a checkout.");
        case "not_payable":
          return fail(
            c,
            409,
            "intent_not_payable",
            `This intent has no card ready to pay (status ${out.status}).`,
            { status: out.status },
          );
        case "no_checkout":
          return fail(c, 422, "no_checkout", `${out.merchant} has no registered agent checkout.`, {
            merchant: out.merchant,
          });
        case "in_progress":
          c.header("Retry-After", "2");
          return fail(c, 409, "conflict", "A checkout for this intent is already running.");
        case "already_paid":
          return answer("already_paid");
        case "paid":
          return answer("paid", null, out.merchantRef);
        case "declined":
          return answer("declined", out.reason);
        case "unknown":
          return answer("unknown");
      }
    },
  );

  return app;
}

/** Seconds until the next UTC midnight, at least 1. */
function secondsToUtcMidnight(): number {
  const now = Date.now();
  const midnight = Math.floor(now / 86_400_000 + 1) * 86_400_000;
  return Math.max(1, Math.ceil((midnight - now) / 1000));
}
