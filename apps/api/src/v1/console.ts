/**
 * The console (ADR 0018, 4.10; ADR 0016 rules 40, 44 to 48; unit 28).
 *
 * Operators only, signed in with the authenticator code too (aal2). POST
 * /console/sessions starts a session; every other request names it in the
 * X-Console-Session header, and the database ends it after 8 hours, or 30
 * minutes without a request (rule 46). Every write records an admin_actions
 * row in the same transaction (rule 47). The console reads every workspace
 * but never sees a key: approving a key request does not make the key (unit
 * 26). It sees payments as counts and states; one payment's amount and payee
 * open only with a reason the log keeps (0045, screen 58).
 */
import type {
  AdminRefusal,
  ConsoleAction,
  ConsoleApiRequest,
  ConsoleCursor,
  ConsoleKeyRequest,
  ConsoleOpenedPayment,
  ConsolePayment,
  ConsolePlan,
  ConsoleWorkspace,
  ConsoleWrite,
  QueueItem,
  SandboxRow,
} from "@ase/application";
import { v1 } from "@ase/contracts";
import { instant } from "@ase/domain";
import { Hono, type Context, type MiddlewareHandler } from "hono";
import { personAuth, type PersonEnv } from "../auth.js";
import type { ApiDeps } from "../deps.js";
import { fail } from "../http.js";
import { readBody } from "./body.js";

type ConsoleEnv = {
  Variables: PersonEnv["Variables"] & { operatorId: string; sessionId: string };
};

const UUID_CURSOR = /^(\d{1,15})_([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/i;
const SEQ_CURSOR = /^(\d{1,15})_(\d{1,19})$/;
const NEEDS_AAL2 = "The console needs your authenticator code too. Sign in again with it.";
const STATUS = { pending: "waiting", approved: "approved", rejected: "rejected" } as const;
const STATE = { waiting: "pending", approved: "approved", rejected: "rejected" } as const;

const SANDBOX_STATUS = { pending: "waiting", approved: "approved", rejected: "rejected" } as const;
const SANDBOX_STATE = { waiting: "pending", approved: "approved", rejected: "rejected" } as const;
const MICRO_PER_CENT = 10_000;

const iso = (ms: number | null) => (ms === null ? null : new Date(ms).toISOString());
const naira = (minor: bigint) => ({ minor: minor.toString(), currency: "NGN" as const });
const nextCursor = (next: ConsoleCursor<string> | null) =>
  next === null ? null : `${next.at}_${next.id}`;

const workspaceWire = (w: ConsoleWorkspace): v1.ConsoleWorkspaceItem => ({
  id: w.id,
  name: w.name,
  audience: w.audience,
  mode: w.kind,
  members: w.members,
  createdAt: new Date(w.createdAt).toISOString(),
  paused: w.paused,
});

const keyRequestWire = (r: ConsoleKeyRequest): v1.ConsoleKeyRequestItem => ({
  id: r.id,
  purpose: r.purpose,
  environment: r.environment,
  scopes: [...r.scopes],
  status: STATUS[r.status],
  source: r.source,
  createdAt: new Date(r.createdAt).toISOString(),
  decidedAt: iso(r.decidedAt),
  decisionNote: r.decisionNote,
  keyId: r.keyId,
  workspaceId: r.workspaceId,
  contactEmail: r.email,
  contactName: r.name,
  company: r.company,
  framework: r.framework,
  monthlyPayments: r.monthlyPayments,
  callbackUrl: r.callbackUrl,
});

const planWire = (p: ConsolePlan): v1.PlanResponse => ({
  audience: p.audience,
  monthlyPrice: naira(p.monthlyPriceMinor),
  perPaymentFee: naira(p.perPaymentFeeMinor),
});

const METHODS = new Set(["GET", "POST", "PUT", "PATCH", "DELETE"]);
const apiRequestWire = (r: ConsoleApiRequest): v1.ApiRequestItem => ({
  id: r.id,
  at: new Date(r.at).toISOString(),
  workspaceId: r.workspaceId,
  caller: r.caller,
  // The log only records these; anything else would be a fault upstream.
  method: (METHODS.has(r.method) ? r.method : "GET") as v1.ApiRequestItem["method"],
  path: r.path,
  status: r.status,
  errorCode: r.errorCode,
  durationMs: r.durationMs,
});

const actionWire = (a: ConsoleAction): v1.ConsoleActionItem => ({
  id: a.id,
  at: new Date(a.at).toISOString(),
  action: a.action,
  targetId: a.targetId,
  details: { ...a.details },
});

const paymentWire = (p: ConsolePayment): v1.ConsolePaymentItem => ({
  id: p.id,
  workspaceId: p.workspaceId,
  workspaceName: p.workspaceName,
  mode: p.kind,
  status: p.status,
  stage: p.stage,
  rail: p.rail,
  createdAt: new Date(p.createdAt).toISOString(),
  accountLast4: p.accountLast4,
});
const openedWire = (p: ConsoleOpenedPayment): v1.ConsoleOpenedPaymentResponse => ({
  id: p.id,
  workspaceId: p.workspaceId,
  amount: { minor: p.amountMinor.toString(), currency: p.currency },
  rail: p.rail,
  payee: p.payee === null ? null : { ...p.payee },
  merchant: p.merchant,
});

/** Micro-dollars to US cents, rounded down. */
const cents = (micro: number) => ({
  minor: Math.floor(Math.max(0, micro) / MICRO_PER_CENT).toString(),
  currency: "USD" as const,
});

const sandboxRequestWire = (r: QueueItem): v1.ConsoleSandboxRequestItem => ({
  id: r.id,
  email: r.email,
  name: r.name,
  building: r.building,
  company: r.company,
  status: SANDBOX_STATUS[r.status],
  note: r.note,
  workspaceId: r.workspaceId,
  createdAt: new Date(r.createdAt).toISOString(),
  decidedAt: iso(r.decidedAt),
});

const sandboxWire = (s: SandboxRow): v1.ConsoleSandboxItem => ({
  workspaceId: s.workspaceId,
  name: s.name,
  ownerEmail: s.ownerEmail,
  createdAt: new Date(s.createdAt).toISOString(),
  status: s.status,
  dailyLimit: s.dailyLimit,
  paymentsToday: s.intentsToday,
  paymentsMonth: s.intentsMonth,
  claudeCallsMonth: s.claudeCallsMonth,
  claudeSpendMonth: cents(s.costMonthMicroUsd),
  lastActivityAt: iso(s.lastActivityAt),
});

/** The older admin use cases' refusals, in the console's words. */
function adminRefused(c: Context<ConsoleEnv>, out: AdminRefusal) {
  switch (out.reason) {
    case "not_operator":
      return fail(c, 403, "forbidden", "Only Àṣẹ operators use the console.");
    case "not_found":
      return fail(c, 404, "not_found", "Nothing by that id.");
    case "invalid":
      return fail(c, 400, "validation_failed", out.message);
    case "conflict":
      return fail(c, 409, "conflict", out.message);
  }
}

/** The database's refusal, said plainly. */
function refused(c: Context<ConsoleEnv>, out: Exclude<ConsoleWrite, { kind: "done" }>) {
  switch (out.kind) {
    case "not_operator":
      return fail(c, 403, "forbidden", "Only Àṣẹ operators use the console.");
    case "not_found":
      return fail(c, 404, "not_found", "Nothing by that id.");
    case "conflict":
      return fail(c, 409, "conflict", out.message);
    case "invalid":
      return fail(c, 400, "validation_failed", out.message);
  }
}

/** `?before&limit` plus a list's own filters; the cursor's id is a uuid or a number. */
function pageOf<T extends { before?: string | undefined; limit: number }>(
  c: Context<ConsoleEnv>,
  schema: { safeParse(v: unknown): { success: true; data: T } | { success: false } },
  pattern: RegExp,
):
  { ok: true; query: T; before: ConsoleCursor<string> | null } | { ok: false; response: Response } {
  const q = schema.safeParse(c.req.query());
  const match = q.success && q.data.before !== undefined ? pattern.exec(q.data.before) : null;
  if (!q.success || (q.data.before !== undefined && match === null)) {
    return {
      ok: false,
      response: fail(c, 400, "validation_failed", "Use before (a cursor) and limit 1 to 50."),
    };
  }
  return {
    ok: true,
    query: q.data,
    before:
      match === null
        ? null
        : { at: instant(Number(match[1])), id: (match[2] as string).toLowerCase() },
  };
}

export function consoleRoutes(deps: ApiDeps): Hono<ConsoleEnv> {
  const app = new Hono<ConsoleEnv>();
  const c0 = deps.console;

  app.use("*", personAuth(deps) as unknown as MiddlewareHandler<ConsoleEnv>);

  // Every route but starting a session needs a live one of your own.
  const session: MiddlewareHandler<ConsoleEnv> = async (c, next) => {
    const out = await c0.open(c.get("identity"), c.req.header(v1.CONSOLE_SESSION_HEADER));
    switch (out.kind) {
      case "needs_aal2":
        return fail(c, 401, "fresh_sign_in_required", NEEDS_AAL2);
      case "signed_out":
        return fail(c, 401, "unauthorized", "Your console session has ended. Start a new one.");
      case "open":
        c.set("operatorId", out.operatorId);
        c.set("sessionId", out.sessionId);
        return next();
    }
  };

  app.post("/sessions", async (c) => {
    const out = await c0.start(c.get("identity"));
    switch (out.kind) {
      case "needs_aal2":
        return fail(c, 401, "fresh_sign_in_required", NEEDS_AAL2);
      case "forbidden":
        return fail(c, 403, "forbidden", "Only Àṣẹ operators use the console.");
      case "started":
        return c.json<v1.ConsoleSessionResponse>(
          {
            sessionId: out.sessionId,
            expiresAt: new Date(out.expiresAt).toISOString(),
            idleAfterMinutes: 30,
          },
          201,
        );
    }
  });

  app.use("/sessions/current/*", session);
  for (const path of ["/overview", "/workspaces", "/workspaces/*", "/key-requests"]) {
    app.use(path, session);
  }
  for (const path of ["/key-requests/*", "/plans", "/plans/*", "/requests", "/actions"]) {
    app.use(path, session);
  }
  for (const path of ["/payments", "/payments/*"]) {
    app.use(path, session);
  }
  for (const path of ["/sandbox-requests", "/sandbox-requests/*", "/sandboxes", "/sandboxes/*"]) {
    app.use(path, session);
  }
  app.use("/claude", session);

  app.post("/sessions/current/end", async (c) => {
    await c0.end(c.get("operatorId"), c.get("sessionId"));
    return c.body(null, 204);
  });

  app.get("/overview", async (c) => {
    const o = await c0.overview(c.get("operatorId"));
    // 10,000 micro-dollars to the cent, rounded down.
    const cents = o.claudeMicroUsdToday / 10_000n;
    return c.json<v1.ConsoleOverviewResponse>({
      workspaces: o.workspaces,
      paymentsToday: o.paymentsToday,
      waitingKeyRequests: o.waitingKeyRequests,
      claudeSpendToday: { minor: cents.toString(), currency: "USD" },
    });
  });

  app.get("/workspaces", async (c) => {
    const p = pageOf(c, v1.pageQuery, UUID_CURSOR);
    if (!p.ok) return p.response;
    const out = await c0.workspaces(c.get("operatorId"), p.before, p.query.limit);
    return c.json<v1.ConsoleWorkspacesResponse>({
      items: out.items.map(workspaceWire),
      next: nextCursor(out.next),
    });
  });

  app.get("/workspaces/:id", async (c) => {
    const w = await c0.workspace(c.get("operatorId"), c.req.param("id"));
    if (w === null) return fail(c, 404, "not_found", "No such workspace.");
    return c.json<v1.ConsoleWorkspaceItem>(workspaceWire(w));
  });

  app.post("/workspaces/:id/audience", async (c) => {
    const body = await readBody(c, v1.consoleAudienceRequest);
    if (!body.ok) return body.response;
    const id = c.req.param("id");
    const out = await c0.setAudience(
      c.get("operatorId"),
      id,
      body.value.audience,
      body.value.reason,
    );
    if (out.kind !== "done") return refused(c, out);
    const w = await c0.workspace(c.get("operatorId"), id);
    if (w === null) return fail(c, 404, "not_found", "No such workspace.");
    return c.json<v1.ConsoleWorkspaceItem>(workspaceWire(w));
  });

  app.get("/key-requests", async (c) => {
    const p = pageOf(c, v1.consoleKeyRequestsQuery, UUID_CURSOR);
    if (!p.ok) return p.response;
    const status = p.query.status === undefined ? null : STATE[p.query.status];
    const out = await c0.keyRequests(c.get("operatorId"), status, p.before, p.query.limit);
    return c.json<v1.ConsoleKeyRequestsResponse>({
      items: out.items.map(keyRequestWire),
      next: nextCursor(out.next),
    });
  });

  app.post("/key-requests/:id/approve", async (c) => {
    const body = await readBody(c, v1.consoleApproveRequest);
    if (!body.ok) return body.response;
    const out = await c0.decide(c.get("operatorId"), c.req.param("id"), {
      approve: true,
      workspaceId: body.value.workspaceId ?? null,
      note: body.value.note ?? null,
    });
    if (out.kind !== "decided") return refused(c, out);
    return c.json<v1.ConsoleKeyRequestItem>(keyRequestWire(out.request));
  });

  app.post("/key-requests/:id/reject", async (c) => {
    const body = await readBody(c, v1.consoleRejectRequest);
    if (!body.ok) return body.response;
    const out = await c0.decide(c.get("operatorId"), c.req.param("id"), {
      approve: false,
      reason: body.value.reason,
    });
    if (out.kind !== "decided") return refused(c, out);
    return c.json<v1.ConsoleKeyRequestItem>(keyRequestWire(out.request));
  });

  app.get("/plans", async (c) =>
    c.json<v1.ConsolePlansResponse>({ items: (await c0.plans()).map(planWire) }),
  );

  app.put("/plans/:audience", async (c) => {
    const audience = v1.audience.safeParse(c.req.param("audience"));
    if (!audience.success) return fail(c, 404, "not_found", "No such plan.");
    const body = await readBody(c, v1.consolePlanRequest);
    if (!body.ok) return body.response;
    const out = await c0.setPlan(
      c.get("operatorId"),
      {
        audience: audience.data,
        monthlyPriceMinor: BigInt(body.value.monthlyPrice.minor),
        perPaymentFeeMinor: BigInt(body.value.perPaymentFee.minor),
      },
      body.value.reason,
    );
    if (out.kind !== "set") return refused(c, out);
    return c.json<v1.PlanResponse>(planWire(out.plan));
  });

  app.get("/requests", async (c) => {
    const p = pageOf(c, v1.apiRequestsQuery, SEQ_CURSOR);
    if (!p.ok) return p.response;
    const out = await c0.apiRequests(
      c.get("operatorId"),
      p.query.workspaceId?.toLowerCase() ?? null,
      p.before,
      p.query.limit,
    );
    return c.json<v1.ApiRequestsResponse>({
      items: out.items.map(apiRequestWire),
      next: nextCursor(out.next),
    });
  });

  app.get("/payments/counts", async (c) => {
    const q = v1.consolePaymentCountsQuery.safeParse(c.req.query());
    if (!q.success) return fail(c, 400, "validation_failed", "Use days 1, 7 or 30.");
    const days = Number(q.data.days) as 1 | 7 | 30;
    const items = await c0.paymentCounts(c.get("operatorId"), days);
    return c.json<v1.ConsolePaymentCountsResponse>({
      days,
      items: items.map((w) => ({
        workspaceId: w.workspaceId,
        name: w.name,
        mode: w.kind,
        waiting: w.waiting,
        moving: w.moving,
        paid: w.paid,
        stopped: w.stopped,
        needsAttention: w.needsAttention,
      })),
    });
  });

  app.get("/payments", async (c) => {
    const p = pageOf(c, v1.consolePaymentsQuery, UUID_CURSOR);
    if (!p.ok) return p.response;
    const out = await c0.payments(
      c.get("operatorId"),
      { workspaceId: p.query.workspaceId ?? null, stage: p.query.stage ?? null },
      p.before,
      p.query.limit,
    );
    return c.json<v1.ConsolePaymentsResponse>({
      items: out.items.map(paymentWire),
      next: nextCursor(out.next),
    });
  });

  // A POST, not a GET: it writes the reason to the log before it answers.
  app.post("/payments/:id/open", async (c) => {
    const body = await readBody(c, v1.consoleOpenPaymentRequest);
    if (!body.ok) return body.response;
    const out = await c0.openPayment(c.get("operatorId"), c.req.param("id"), body.value.reason);
    if (out.kind !== "opened") return refused(c, out);
    c.header("Cache-Control", "no-store");
    return c.json<v1.ConsoleOpenedPaymentResponse>(openedWire(out.payment));
  });

  app.get("/actions", async (c) => {
    const p = pageOf(c, v1.pageQuery, UUID_CURSOR);
    if (!p.ok) return p.response;
    const out = await c0.actions(c.get("operatorId"), p.before, p.query.limit);
    return c.json<v1.ConsoleActionsResponse>({
      items: out.items.map(actionWire),
      next: nextCursor(out.next),
    });
  });

  // --- Screens 35 to 37: sandbox requests, sandboxes, Claude (unit 32) ---
  const admin = deps.platform.admin;

  app.get("/sandbox-requests", async (c) => {
    const q = v1.consoleSandboxRequestsQuery.safeParse(c.req.query());
    if (!q.success) {
      return fail(c, 400, "validation_failed", "status is waiting, approved or rejected.");
    }
    const out = await admin.requests(c.get("operatorId"), SANDBOX_STATE[q.data.status]);
    if (!out.ok) return adminRefused(c, out);
    return c.json<v1.ConsoleSandboxRequestsResponse>({ items: out.value.map(sandboxRequestWire) });
  });

  app.post("/sandbox-requests/:id/approve", async (c) => {
    const out = await admin.approve(c.get("operatorId"), c.req.param("id").toLowerCase());
    if (!out.ok) return adminRefused(c, out);
    return c.json<v1.ConsoleSandboxApproveResponse>(
      { workspaceId: out.value.workspaceId, created: out.value.created },
      out.value.created ? 201 : 200,
    );
  });

  app.post("/sandbox-requests/:id/reject", async (c) => {
    const body = await readBody(c, v1.consoleSandboxRejectRequest);
    if (!body.ok) return body.response;
    const out = await admin.reject(
      c.get("operatorId"),
      c.req.param("id").toLowerCase(),
      body.value.note ?? null,
    );
    if (!out.ok) return adminRefused(c, out);
    return c.body(null, 204);
  });

  app.get("/sandboxes", async (c) => {
    const out = await admin.sandboxes(c.get("operatorId"));
    if (!out.ok) return adminRefused(c, out);
    return c.json<v1.ConsoleSandboxesResponse>({ items: out.value.map(sandboxWire) });
  });

  for (const action of ["pause", "resume", "remove"] as const) {
    app.post(`/sandboxes/:id/${action}`, async (c) => {
      const out = await admin.sandbox(
        c.get("operatorId"),
        c.req.param("id").toLowerCase(),
        action,
        null,
      );
      if (!out.ok) return adminRefused(c, out);
      return c.body(null, 204);
    });
  }

  app.post("/sandboxes/:id/limit", async (c) => {
    const body = await readBody(c, v1.consoleSandboxLimitRequest);
    if (!body.ok) return body.response;
    const out = await admin.sandbox(
      c.get("operatorId"),
      c.req.param("id").toLowerCase(),
      "limit",
      body.value.dailyLimit,
    );
    if (!out.ok) return adminRefused(c, out);
    return c.body(null, 204);
  });

  const claude = async (c: Context<ConsoleEnv>) => {
    const out = await admin.overview(c.get("operatorId"));
    if (!out.ok) return adminRefused(c, out);
    const o = out.value;
    return c.json<v1.ConsoleClaudeResponse>({
      checksEnabled: o.checksEnabled,
      monthlyLimit: cents(o.limitMicroUsd),
      spendMonth: cents(o.costMonthMicroUsd),
      sandboxSpendMonth: cents(o.sandboxCostMonthMicroUsd),
      callsToday: o.callsToday,
      callsMonth: o.callsMonth,
      inputTokensMonth: o.inputTokensMonth,
      outputTokensMonth: o.outputTokensMonth,
    });
  };

  app.get("/claude", claude);

  app.put("/claude", async (c) => {
    const body = await readBody(c, v1.consoleClaudeRequest);
    if (!body.ok) return body.response;
    const limit = body.value.monthlyLimit;
    const out = await admin.settings(c.get("operatorId"), {
      limitMicroUsd: limit === undefined ? null : Number(limit.minor) * MICRO_PER_CENT,
      checksEnabled: body.value.checksEnabled ?? null,
    });
    if (!out.ok) return adminRefused(c, out);
    return claude(c);
  });

  return app;
}
