/**
 * The approvals inbox and answering a held payment (ADR 0018, 4.5). The
 * rules are in the use cases and the domain; these routes read the request,
 * the person's sign-in time, and word the answer.
 *
 * The dashboard's older /v1/member/intents/{id}/approve and /reject answer
 * through the same use case (see member.ts), so every way in checks the
 * same rules and writes an approval row.
 */
import {
  APPROVAL_TTL_MS,
  type AnswerOutcome,
  type ApprovalItem,
  type SessionTimes,
  type StoredAction,
} from "@ase/application";
import { v1, type ErrorCode, type ErrorResponse } from "@ase/contracts";
import { instant } from "@ase/domain";
import { Hono, type Context } from "hono";
import type { ContentfulStatusCode } from "hono/utils/http-status";
import { memberAuth, type MemberEnv } from "../auth.js";
import type { ApiDeps } from "../deps.js";
import { fail } from "../http.js";
import { readBody } from "./body.js";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** The same rule as member_actions.idempotency_key (migration 0018). */
const ACTION_KEY = /^[A-Za-z0-9_.:-]{8,128}$/;

const iso = (ms: number) => new Date(ms).toISOString();
const error = (code: ErrorCode, message: string, details: unknown = null): ErrorResponse => ({
  error: { code, message, details },
});

const REFUSED: Record<
  Extract<AnswerOutcome, { kind: "refused" }>["why"],
  [ContentfulStatusCode, ErrorCode, string]
> = {
  not_an_approver: [403, "forbidden", "Only an owner or approver can answer a payment."],
  prepared_it: [403, "forbidden", "You prepared this payment, so someone else answers it."],
  recorded_it: [
    403,
    "forbidden",
    "You recorded this bill, so someone else answers it. An owner may answer their own up to the two-person line.",
  ],
  supplier_stopped: [
    409,
    "conflict",
    "This supplier is stopped. Decline the payment, or say yes to the supplier again first.",
  ],
  owner_first: [403, "forbidden", "This amount is above the ladder, so the owner answers first."],
  above_limit: [403, "forbidden", "This amount is above your approval limit."],
  already_answered: [409, "conflict", "You already answered this payment."],
  declined: [409, "conflict", "Someone already declined this payment."],
  complete: [409, "conflict", "This payment already has every yes it needs."],
  no_price: [422, "decision_refused", "The dollar price isn't locked yet. Try again."],
  fresh_sign_in: [
    401,
    "fresh_sign_in_required",
    "Above ₦5,000,000 you need to have signed in within 15 minutes. Sign in again.",
  ],
};

/** How an answer is told, by the new route and the dashboard's older ones. */
export function answerWire(id: string, out: AnswerOutcome): Omit<StoredAction, "requestHash"> {
  const refused = (reason: string, message: string, details: Record<string, unknown> = {}) => ({
    httpStatus: 422,
    response: error("decision_refused", message, { reason, ...details }),
  });
  const done = (status: string, step: 1 | 2) => ({
    httpStatus: 200,
    response: { intentId: id, status, step } satisfies v1.ApprovalAnswerResponse,
  });
  switch (out.kind) {
    case "approved":
      return done("approved", out.step);
    case "awaiting_second":
      return done("awaiting_approval", out.step);
    case "declined":
      return done("rejected", out.step);
    case "not_found":
      return { httpStatus: 404, response: error("not_found", "No such payment.") };
    case "not_awaiting_approval":
      return {
        httpStatus: 409,
        response: error("conflict", `Nothing to answer: it is already ${out.status}.`, {
          status: out.status,
        }),
      };
    case "refused": {
      const [httpStatus, code, message] = REFUSED[out.why];
      return { httpStatus, response: error(code, message, { reason: out.why }) };
    }
    case "bad_reason":
      return {
        httpStatus: 400,
        response: error("validation_failed", "A reason can be at most 1,000 characters."),
      };
    case "no_mandate":
      return refused("no_mandate", "The agent has no active mandate, so nothing can be approved.");
    case "mandate_changed":
      return refused(
        "mandate_changed",
        "The mandate changed after this was held. The agent must ask again.",
      );
    case "agent_paused":
      return refused("agent_paused", "The agent is paused. Resume it, then approve.");
    case "payee_unavailable":
      return refused(
        "payee_unavailable",
        "The payee was removed or its bank details changed since this was held. Decline it and ask again.",
      );
    case "over_budget":
      return refused("over_budget", "Approving would go over this period's budget.", {
        remaining: { minor: out.remaining.minor.toString(), currency: out.remaining.currency },
      });
    case "price_changed":
      if (out.relock.kind === "locked_price_moved") {
        return refused(
          "locked_price_moved",
          "The dollar price has moved too far since the first approval. Decline this payment and have the agent ask again.",
          { relock: out.relock.kind },
        );
      }
      return refused(
        "price_changed",
        "The dollar price moved since it was held. Look at the new amount and approve again.",
        { relock: out.relock.kind },
      );
  }
}

/**
 * When the person signed in, from their token (rule 18). memberAuth has
 * already checked the token, so it is read again only for its times.
 */
export async function sessionTimes(c: Context, deps: Pick<ApiDeps, "platform" | "approvals">) {
  const match = /^bearer +(\S+)$/i.exec(c.req.header("authorization") ?? "");
  const identity = match === null ? null : await deps.platform.identities.identify(match[1] ?? "");
  const now = deps.approvals.clock.now();
  return {
    signedInAt: identity?.signedInAt ?? null,
    issuedAt: identity?.issuedAt ?? instant(now),
  } satisfies SessionTimes;
}

const money = (m: { minor: bigint; currency: string }) => ({
  minor: m.minor.toString(),
  currency: m.currency as "NGN" | "USD",
});

function itemWire(item: ApprovalItem): v1.ApprovalItem {
  const p = item.payment;
  const i = p.intent;
  const naira = p.nairaMinor ?? p.quotedNairaMinor;
  return {
    intentId: i.id,
    agentName: p.agentName,
    rail: i.rail,
    amount: money(i.amount),
    nairaValue: naira === null ? null : { minor: naira.toString(), currency: "NGN" },
    priceLocked: p.nairaMinor !== null,
    merchant: i.merchant,
    payeeId: i.payeeId,
    task: i.task,
    reason: i.reason,
    preparedBy: p.preparedBy,
    step: item.step,
    needsFreshSignIn: item.needsFreshSignIn,
    answers: p.answers.map((a) => ({
      userId: a.userId,
      name: null,
      step: a.step,
      answer: a.answer,
      reason: a.reason,
      at: iso(a.createdAt),
    })),
    createdAt: iso(i.createdAt),
    expiresAt: iso(i.createdAt + APPROVAL_TTL_MS),
  };
}

/** /v1/approvals: owners and approvers of the named workspace. */
export function approvalsRoutes(deps: ApiDeps): Hono<MemberEnv> {
  const app = new Hono<MemberEnv>();
  app.use("/approvals", memberAuth(deps));
  app.use("/approvals/*", memberAuth(deps));

  app.get("/approvals", async (c) => {
    const out = await deps.approvals.list(c.get("member"));
    if (out.kind === "forbidden") {
      return fail(c, 403, "forbidden", "Only an owner or approver has an approvals inbox.");
    }
    return c.json<v1.ApprovalsResponse>({ items: out.items.map(itemWire) });
  });

  app.post("/approvals/:intentId", async (c) => {
    const raw = c.req.param("intentId");
    if (!UUID.test(raw)) return fail(c, 404, "not_found", "No such payment.");
    const id = raw.toLowerCase();
    const key = c.req.header("idempotency-key");
    if (key !== undefined && !ACTION_KEY.test(key)) {
      return fail(
        c,
        400,
        "validation_failed",
        "Idempotency-Key must be 8 to 128 letters, digits or _ . : -",
      );
    }
    const body = await readBody(c, v1.approvalAnswerRequest);
    if (!body.ok) return body.response;
    const member = c.get("member");
    const answer = { answer: body.value.answer, reason: body.value.reason ?? null };
    const act = async () =>
      answerWire(id, await deps.approvals.answer(member, id, answer, await sessionTimes(c, deps)));

    // A key is optional: answering twice is refused anyway, but with a key a
    // retry gets the first answer back instead of "already answered".
    if (key === undefined) {
      const out = await act();
      return c.json(out.response, out.httpStatus as ContentfulStatusCode);
    }
    const requestHash = deps.sha256Hex(JSON.stringify(["answer", id, answer]));
    const out = await deps.member.action(member, key, requestHash, async () => ({
      requestHash,
      ...(await act()),
    }));
    if (out.kind === "key_reused") {
      return fail(
        c,
        422,
        "idempotency_key_reused",
        "This Idempotency-Key was used for a different request.",
      );
    }
    if (out.replayed) c.header("Idempotent-Replayed", "true");
    return c.json(out.action.response, out.action.httpStatus as ContentfulStatusCode);
  });

  return app;
}
