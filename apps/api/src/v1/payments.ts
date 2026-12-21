/**
 * Payments, for people (ADR 0018, 4.5): every intent of the workspace,
 * one intent's whole story, and a check of one payment's receipt. Owners,
 * approvers, payers and finance viewers; developers get 403.
 *
 * POST /v1/payments is the payments desk: an owner or payer prepares a
 * payment and it goes through the same engine as an agent's (unit 34).
 */
import { createHash } from "node:crypto";
import type { HeldPaymentRecord, PaymentDetail } from "@ase/application";
import {
  createPaymentRequest,
  idempotencyKey,
  v1,
  type PaymentDetailResponse,
} from "@ase/contracts";
import { IntentId, instant } from "@ase/domain";
import { DESK_KEY_MAX } from "@ase/application";
import { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import { memberAuth, type MemberEnv } from "../auth.js";
import type { ApiDeps } from "../deps.js";
import { canonicalJson } from "../canonical-json.js";
import { fail } from "../http.js";
import { MAX_BODY_BYTES } from "./intents.js";
import { detailWire } from "./member.js";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** `<created at, epoch ms>_<id>`: the same cursor as the dashboard inbox. */
const CURSOR = /^(\d{1,15})_([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/i;

const NOT_FOR_DEVELOPERS = "Developers can't read payments. Ask an owner for another role.";

const iso = (ms: number) => new Date(ms).toISOString();
const money = (m: { minor: bigint; currency: string }) => ({
  minor: m.minor.toString(),
  currency: m.currency as "NGN" | "USD",
});

export function paymentWire(p: HeldPaymentRecord): v1.PaymentItem {
  const i = p.intent;
  const naira = p.nairaMinor ?? p.quotedNairaMinor;
  return {
    intentId: i.id,
    status: i.status,
    rail: i.rail,
    amount: money(i.amount),
    nairaValue: naira === null ? null : { minor: naira.toString(), currency: "NGN" },
    priceLocked: p.nairaMinor !== null,
    merchant: i.merchant,
    payeeId: i.payeeId,
    task: i.task,
    reason: i.reason,
    agentName: p.agentName,
    preparedBy: p.preparedBy,
    answers: p.answers.map((a) => ({
      userId: a.userId,
      name: null,
      step: a.step,
      answer: a.answer,
      reason: a.reason,
      at: iso(a.createdAt),
    })),
    createdAt: iso(i.createdAt),
  };
}

function paymentDetailWire(d: PaymentDetail): PaymentDetailResponse {
  return {
    ...detailWire(d),
    payment: paymentWire(d.record),
    receipt:
      d.receipt === null
        ? null
        : { ...d.receipt, seq: d.receipt.seq.toString(), keyIds: [...d.receipt.keyIds] },
  };
}

export function paymentsRoutes(deps: ApiDeps): Hono<MemberEnv> {
  const app = new Hono<MemberEnv>();
  app.use("/payments", memberAuth(deps));
  app.use("/payments/*", memberAuth(deps));

  app.get("/payments", async (c) => {
    const q = v1.paymentsQuery.safeParse(c.req.query());
    const cursor = q.success && q.data.before !== undefined ? CURSOR.exec(q.data.before) : null;
    if (!q.success || (q.data.before !== undefined && cursor === null)) {
      return fail(
        c,
        400,
        "validation_failed",
        "Filters are state, payeeId, currency (NGN or USD), from and to (YYYY-MM-DD), before (a cursor) and limit 1 to 50.",
      );
    }
    const before =
      cursor === null
        ? null
        : {
            createdAt: instant(Number(cursor[1])),
            id: IntentId((cursor[2] as string).toLowerCase()),
          };
    const out = await deps.payments.list(
      c.get("member"),
      {
        state: q.data.state ?? null,
        payeeId: q.data.payeeId?.toLowerCase() ?? null,
        fromDay: q.data.from ?? null,
        toDay: q.data.to ?? null,
        currency: q.data.currency ?? null,
      },
      before,
      q.data.limit,
    );
    switch (out.kind) {
      case "forbidden":
        return fail(c, 403, "forbidden", NOT_FOR_DEVELOPERS);
      case "bad_range":
        return fail(c, 400, "validation_failed", "'from' must be on or before 'to'.");
      case "page":
        return c.json<v1.PaymentsResponse>({
          items: out.items.map(paymentWire),
          next: out.next === null ? null : `${out.next.createdAt}_${out.next.id}`,
        });
    }
  });

  app.post(
    "/payments",
    bodyLimit({
      maxSize: MAX_BODY_BYTES,
      onError: (c) =>
        fail(c, 413, "payload_too_large", `The body must be at most ${MAX_BODY_BYTES} bytes.`),
    }),
    async (c) => {
      const member = c.get("member");
      if (member.role !== "owner" && member.role !== "payer") {
        return fail(c, 403, "forbidden", "Only owners and payers can prepare a payment.");
      }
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
      if (!key.success || key.data.length > DESK_KEY_MAX) {
        return fail(
          c,
          400,
          "validation_failed",
          `Idempotency-Key must be 1 to ${DESK_KEY_MAX} printable ASCII characters.`,
          [{ path: "Idempotency-Key", message: `1 to ${DESK_KEY_MAX} printable ASCII characters` }],
        );
      }
      let json: unknown;
      try {
        json = JSON.parse(await c.req.text());
      } catch {
        return fail(c, 400, "validation_failed", "The body is not valid JSON.");
      }
      const parsed = createPaymentRequest.safeParse(json);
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
      const out = await deps.payments.prepare(member, {
        idempotencyKey: key.data,
        requestHash: createHash("sha256").update(canonicalJson(body), "utf8").digest("hex"),
        rail: body.rail,
        amountMinor: BigInt(body.amount.minor),
        currency: body.amount.currency,
        merchant: body.rail === "card" ? body.merchant : null,
        payeeId: body.rail === "card" ? null : body.payeeId.toLowerCase(),
        task: body.task ?? null,
        reason: body.reason,
      });
      switch (out.kind) {
        case "forbidden":
          return fail(c, 403, "forbidden", "Only owners and payers can prepare a payment.");
        case "no_desk":
          // Every workspace gets a desk when it is made (migration 0028).
          return fail(c, 500, "internal", "This workspace has no payments desk.");
        case "key_reused":
          return fail(
            c,
            422,
            "idempotency_key_reused",
            "This Idempotency-Key was already used with a different body. Use a new key for a new payment.",
          );
        case "daily_limit":
          c.header("Retry-After", String(secondsToUtcMidnight()));
          return fail(
            c,
            429,
            "rate_limited",
            `This sandbox has made its ${out.limit} payments for today. It can make more after midnight UTC.`,
            { limit: out.limit },
          );
        case "created":
        case "replayed":
        case "evaluating": {
          if (out.kind !== "created") c.header("Idempotent-Replayed", "true");
          if (out.kind === "evaluating") c.header("Retry-After", "1");
          const found = await deps.payments.get(member, out.intent.id);
          if (found.kind !== "found") {
            throw new Error(`a prepared payment could not be read back: ${found.kind}`);
          }
          return c.json<PaymentDetailResponse>(
            paymentDetailWire(found.payment),
            out.kind === "evaluating" ? 202 : 201,
          );
        }
      }
    },
  );

  // Before /payments/:id, which would take "summary" for an id.
  app.get("/payments/summary", async (c) => {
    const q = v1.paymentsSummaryQuery.safeParse(c.req.query());
    if (!q.success) return fail(c, 400, "validation_failed", "period is week or month.");
    const out = await deps.payments.summary(c.get("member"), q.data.period);
    if (out.kind === "forbidden") return fail(c, 403, "forbidden", NOT_FOR_DEVELOPERS);
    const s = out.summary;
    const line = (l: { currency: "NGN" | "USD"; count: number; totalMinor: bigint }) => ({
      currency: l.currency,
      count: l.count,
      total: { minor: l.totalMinor.toString(), currency: l.currency },
    });
    return c.json<v1.PaymentsSummaryResponse>({
      period: s.period,
      from: s.fromDay,
      to: s.toDay,
      timezone: s.timezone,
      paid: s.paid.map((l) => ({
        ...line(l),
        nairaValue:
          l.nairaMinor === null ? null : { minor: l.nairaMinor.toString(), currency: "NGN" },
      })),
      now: {
        waiting: s.waiting.map(line),
        moving: s.moving.map(line),
        attention: s.attention.map(line),
      },
      stopped: s.stopped,
    });
  });

  app.get("/payments/:id", async (c) => {
    const id = c.req.param("id");
    if (!UUID.test(id)) return fail(c, 404, "not_found", "No such payment.");
    const out = await deps.payments.get(c.get("member"), id.toLowerCase());
    switch (out.kind) {
      case "forbidden":
        return fail(c, 403, "forbidden", NOT_FOR_DEVELOPERS);
      case "not_found":
        return fail(c, 404, "not_found", "No such payment.");
      case "found":
        return c.json<PaymentDetailResponse>(paymentDetailWire(out.payment));
    }
  });

  // Only this path: GET /v1/receipts/{id} is the agent's, with its key.
  app.get("/receipts/:intentId/verify", memberAuth(deps), async (c) => {
    const member = c.get("member");
    if (member.role === "developer") return fail(c, 403, "forbidden", NOT_FOR_DEVELOPERS);
    const id = c.req.param("intentId");
    const out = UUID.test(id) ? await deps.payments.verify(member, id.toLowerCase()) : null;
    if (out === null || out.kind === "not_found") {
      return fail(c, 404, "not_found", "No such payment.");
    }
    const r = out.result;
    return c.json<v1.ReceiptVerifyResponse>(
      r.ok
        ? { intentId: id.toLowerCase(), ok: true, entries: r.entries, problem: null }
        : {
            intentId: id.toLowerCase(),
            ok: false,
            entries: null,
            problem: {
              code: r.code,
              seq: r.seq === null ? null : r.seq.toString(),
              detail: r.detail,
            },
          },
    );
  });

  return app;
}

/** Seconds until the next UTC midnight, at least 1. */
function secondsToUtcMidnight(): number {
  const now = Date.now();
  const midnight = Math.floor(now / 86_400_000 + 1) * 86_400_000;
  return Math.max(1, Math.ceil((midnight - now) / 1000));
}
