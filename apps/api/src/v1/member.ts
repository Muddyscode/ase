/**
 * /v1/member: the dashboard's routes (ADR 0013, 2.3). Every route needs a
 * person's sign-in token and sees only their workspace. Approve and reject
 * need an Idempotency-Key; a retry with the same key gets the first answer.
 */
import {
  getMemberReceipt,
  verifyReceiptChain,
  type ApproveOutcome,
  type DecisionRecord,
  type IntentDetail,
  type RejectOutcome,
  type StoredAction,
} from "@ase/application";
import {
  approveRequest,
  rejectRequest,
  type ErrorCode,
  type ErrorResponse,
  type InboxResponse,
  type IntentDetailResponse,
  type MeResponse,
  type MemberDecisionResponse,
  type VerifyResponse,
  type AgentsResponse,
  type NewKeyResponse,
} from "@ase/contracts";
import { IntentId, instant } from "@ase/domain";
import { Hono, type Context } from "hono";
import { bodyLimit } from "hono/body-limit";
import type { ContentfulStatusCode } from "hono/utils/http-status";
import { memberAuth, type MemberEnv } from "../auth.js";
import type { ApiDeps } from "../deps.js";
import { fail } from "../http.js";
import { entryWire, toWire } from "../wire.js";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** The same rule as member_actions.idempotency_key (migration 0018). */
const ACTION_KEY = /^[A-Za-z0-9_.:-]{8,128}$/;
const CURSOR = /^(\d{1,15})_([0-9a-f-]{36})$/;
const MAX_BODY = 2048;

const iso = (ms: number) => new Date(ms).toISOString();

type Env = MemberEnv;

function error(code: ErrorCode, message: string, details: unknown = null): ErrorResponse {
  return { error: { code, message, details } };
}

function decisionWire(d: DecisionRecord) {
  return {
    outcome: d.outcome,
    decidedBy: d.decidedBy,
    reason: d.reason,
    decidedAt: iso(d.decidedAt),
    checks: d.checks.map((c) => ({
      rule: c.rule,
      outcome: c.outcome,
      code: c.code,
      message: c.message,
      details: c.details,
    })),
  };
}

function detailWire(d: IntentDetail): IntentDetailResponse {
  return {
    intent: { ...toWire(d.intent), failure: d.failure },
    agentName: d.agentName,
    decisions: d.decisions.map(decisionWire),
    failure: d.failure === null ? null : { code: d.failure.code, message: d.failure.message },
    // The last 4 digits and nothing more, ever.
    cards: d.cards.map((c) => ({
      last4: c.last4,
      issuer: c.issuerId,
      merchant: c.merchant,
      limit: { minor: c.limitMinor.toString(), currency: "USD" as const },
      status: c.status,
      expiresAt: iso(c.expiresAt),
    })),
    attempts: d.attempts.map((a) => ({
      attemptNo: a.attemptNo,
      provider: a.providerId,
      status: a.status,
      at: iso(a.createdAt),
    })),
    settlements: d.settlements.map((s) => ({
      kind: s.kind,
      amount: { minor: s.amount.minor.toString(), currency: s.amount.currency },
    })),
  };
}

/** What a person is told when the money rules refuse an approval. */
function approveAnswer(id: string, out: ApproveOutcome): Omit<StoredAction, "requestHash"> {
  const refused = (reason: string, message: string, details: Record<string, unknown> = {}) => ({
    httpStatus: 422,
    response: error("decision_refused", message, { reason, ...details }),
  });
  switch (out.kind) {
    case "approved":
      return {
        httpStatus: 200,
        response: { intentId: id, status: "approved" } satisfies MemberDecisionResponse,
      };
    case "not_found":
      return { httpStatus: 404, response: error("not_found", "No such intent.") };
    case "not_awaiting_approval":
      return {
        httpStatus: 409,
        response: error("conflict", `Nothing to approve: it is already ${out.status}.`, {
          status: out.status,
        }),
      };
    case "not_an_approver":
      return {
        httpStatus: 403,
        response: error("forbidden", "Only an owner or approver can approve."),
      };
    case "no_mandate":
      return refused("no_mandate", "The agent has no active mandate, so nothing can be approved.");
    case "mandate_changed":
      return refused(
        "mandate_changed",
        "The mandate changed after this was held. The agent must ask again.",
      );
    case "over_budget":
      return refused("over_budget", "Approving would go over this period's budget.", {
        remaining: { minor: out.remaining.minor.toString(), currency: out.remaining.currency },
      });
    case "price_changed":
      return refused(
        "price_changed",
        "The dollar price moved since it was held. Look at the new amount and approve again.",
        { relock: out.relock.kind },
      );
  }
}

function rejectAnswer(id: string, out: RejectOutcome): Omit<StoredAction, "requestHash"> {
  switch (out.kind) {
    case "rejected":
      return {
        httpStatus: 200,
        response: { intentId: id, status: "rejected" } satisfies MemberDecisionResponse,
      };
    case "not_found":
      return { httpStatus: 404, response: error("not_found", "No such intent.") };
    case "not_awaiting_approval":
      return {
        httpStatus: 409,
        response: error("conflict", `Nothing to reject: it is already ${out.status}.`, {
          status: out.status,
        }),
      };
    case "not_an_approver":
      return {
        httpStatus: 403,
        response: error("forbidden", "Only an owner or approver can reject."),
      };
    case "bad_reason":
      return {
        httpStatus: 400,
        response: error("validation_failed", "Give a reason of 1 to 500 characters."),
      };
  }
}

export function memberRoutes(deps: ApiDeps): Hono<Env> {
  const app = new Hono<Env>();
  app.use("*", memberAuth(deps));

  app.get("/me", (c) => {
    const m = c.get("member");
    return c.json<MeResponse>({ userId: m.userId, workspaceId: m.workspaceId, role: m.role });
  });

  // ADR 0014, 2.2, rule 4: the workspace's agents, and a new key (owners only).
  app.get("/agents", async (c) => {
    const items = await deps.platform.keys.list(c.get("member").workspaceId);
    return c.json<AgentsResponse>({
      items: items.map((a) => ({
        id: a.id,
        name: a.name,
        status: a.status,
        keyPrefix: a.keyPrefix,
        keyCreatedAt: iso(a.keyCreatedAt),
      })),
    });
  });

  app.post("/agents/:id/key", async (c) => {
    const id = c.req.param("id");
    const out = await deps.platform.keys.rotate(c.get("member"), id.toLowerCase());
    switch (out.kind) {
      case "forbidden":
        return fail(c, 403, "forbidden", "Only the workspace owner can make an agent key.");
      case "not_found":
        return fail(c, 404, "not_found", "No such agent, or its sandbox is paused.");
      case "created":
        return c.json<NewKeyResponse>(
          {
            agentId: id.toLowerCase(),
            key: out.key,
            keyPrefix: out.prefix,
            keyCreatedAt: iso(out.createdAt),
          },
          201,
        );
    }
  });

  app.get("/inbox", async (c) => {
    const afterText = c.req.query("after");
    let after = null;
    if (afterText !== undefined && afterText !== "") {
      const m = CURSOR.exec(afterText);
      if (m === null || !UUID.test(m[2] as string)) {
        return fail(c, 400, "validation_failed", "The 'after' cursor is not valid.");
      }
      after = { createdAt: instant(Number(m[1])), id: IntentId((m[2] as string).toLowerCase()) };
    }
    const limit = Number(c.req.query("limit") ?? "20");
    const page = await deps.member.inbox(
      c.get("member"),
      after,
      Number.isFinite(limit) ? limit : 20,
    );
    return c.json<InboxResponse>({
      items: page.items.map((i) => ({ ...toWire(i.intent), agentName: i.agentName })),
      next: page.next === null ? null : `${page.next.createdAt}_${page.next.id}`,
    });
  });

  app.get("/intents/:id", async (c) => {
    const id = c.req.param("id");
    const detail = UUID.test(id)
      ? await deps.member.detail(c.get("member"), id.toLowerCase())
      : null;
    if (detail === null) return fail(c, 404, "not_found", "No such intent.");
    return c.json<IntentDetailResponse>(detailWire(detail));
  });

  const limited = bodyLimit({
    maxSize: MAX_BODY,
    onError: (c) =>
      fail(c, 413, "payload_too_large", `The body must be at most ${MAX_BODY} bytes.`),
  });

  /**
   * Shared by approve and reject: the key, the body, then the action, run
   * at most once per (person, key).
   */
  async function decide<T>(
    c: Context<Env>,
    verb: "approve" | "reject",
    parse: (json: unknown) => { ok: true; value: T } | { ok: false; issues: unknown },
    act: (id: string, value: T) => Promise<Omit<StoredAction, "requestHash">>,
  ) {
    const id = c.req.param("id") ?? "";
    if (!UUID.test(id)) return fail(c, 404, "not_found", "No such intent.");
    const key = c.req.header("idempotency-key");
    if (key === undefined) {
      return fail(
        c,
        400,
        "idempotency_key_required",
        "Send an Idempotency-Key header so a retry never decides twice.",
      );
    }
    if (!ACTION_KEY.test(key)) {
      return fail(
        c,
        400,
        "validation_failed",
        "Idempotency-Key must be 8 to 128 letters, digits or _ . : -",
      );
    }
    const text = await c.req.text();
    let json: unknown = {};
    if (text.trim() !== "") {
      try {
        json = JSON.parse(text);
      } catch {
        return fail(c, 400, "validation_failed", "The body is not valid JSON.");
      }
    }
    const parsed = parse(json);
    if (!parsed.ok) {
      return fail(
        c,
        400,
        "validation_failed",
        "The request does not match the schema.",
        parsed.issues,
      );
    }
    const intentId = id.toLowerCase();
    const member = c.get("member");
    const requestHash = deps.sha256Hex(JSON.stringify([verb, intentId, parsed.value]));
    const out = await deps.member.action(member, key, requestHash, async () => ({
      requestHash,
      ...(await act(intentId, parsed.value)),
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
  }

  app.post("/intents/:id/approve", limited, (c) =>
    decide(
      c,
      "approve",
      (json) => {
        const p = approveRequest.safeParse(json);
        return p.success
          ? { ok: true, value: p.data.note ?? null }
          : {
              ok: false,
              issues: p.error.issues.map((i) => ({ path: i.path.join("."), message: i.message })),
            };
      },
      async (id, note) => {
        const m = c.get("member");
        const out = await deps.member.approve(
          m.workspaceId,
          id,
          m.userId,
          note === "" ? null : note,
        );
        return approveAnswer(id, out);
      },
    ),
  );

  app.post("/intents/:id/reject", limited, (c) =>
    decide(
      c,
      "reject",
      (json) => {
        const p = rejectRequest.safeParse(json);
        return p.success
          ? { ok: true, value: p.data.reason }
          : {
              ok: false,
              issues: p.error.issues.map((i) => ({ path: i.path.join("."), message: i.message })),
            };
      },
      async (id, reason) => rejectAnswer(id, await deps.member.reject(c.get("member"), id, reason)),
    ),
  );

  app.get("/receipts/:intentId", async (c) => {
    const id = c.req.param("intentId");
    const view = UUID.test(id)
      ? await getMemberReceipt(
          deps.receipts,
          c.get("member").workspaceId,
          IntentId(id.toLowerCase()),
        )
      : null;
    if (view === null || view.entries.length === 0) {
      return fail(c, 404, "not_found", "No receipt for this intent yet.");
    }
    return c.json({
      intentId: view.intentId,
      entries: view.entries.map(entryWire),
      keys: view.keys,
    });
  });

  // Reads only, but it can be heavy: POST so no cache or prefetch runs it.
  app.post("/receipts/verify", async (c) => {
    const result = await verifyReceiptChain(deps.receipts, c.get("member").workspaceId);
    return c.json<VerifyResponse>(
      result.ok
        ? { ok: true, entries: result.entries, problem: null }
        : {
            ok: false,
            entries: null,
            problem:
              `${result.code}${result.seq === null ? "" : ` at entry ${result.seq.toString()}`}: ` +
              result.detail,
          },
    );
  });

  return app;
}
