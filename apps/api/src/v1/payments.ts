/**
 * Payments, for people (ADR 0018, 4.5): every intent of the workspace,
 * one intent's whole story, and a check of one payment's receipt. Owners,
 * approvers, payers and finance viewers; developers get 403.
 *
 * POST /v1/payments (the payments desk) comes in a later unit.
 */
import type { HeldPaymentRecord, PaymentDetail } from "@ase/application";
import { v1, type PaymentDetailResponse } from "@ase/contracts";
import { IntentId, instant } from "@ase/domain";
import { Hono } from "hono";
import { memberAuth, type MemberEnv } from "../auth.js";
import type { ApiDeps } from "../deps.js";
import { fail } from "../http.js";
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
    receipt: d.receipt === null ? null : { ...d.receipt, keyIds: [...d.receipt.keyIds] },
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
        "Filters are state, payeeId, from and to (YYYY-MM-DD), before (a cursor) and limit 1 to 50.",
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
