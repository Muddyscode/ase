/**
 * The console API (ADR 0018, 4.10; migrations 0029 and 0035) against a
 * real schema. Tokens carry Supabase's aal claim: aal2 means the person
 * also gave their authenticator code.
 */
import type { Clock } from "@ase/application";
import { supabaseTokenVerifier, systemTimer } from "@ase/adapters";
import { errorResponse, v1 } from "@ase/contracts";
import { freshDatabase, seedWorkspace, type SeededWorkspace } from "@ase/db/test-support";
import { instant } from "@ase/domain";
import { workerDeps } from "@ase/worker/wiring";
import type { PGlite } from "@electric-sql/pglite";
import type { Hono } from "hono";
import { SignJWT, createLocalJWKSet, exportJWK, generateKeyPair } from "jose";
import { randomUUID } from "node:crypto";
import { beforeAll, describe, expect, it } from "vitest";
import { createApp } from "../create-app.js";
import { buildDeps } from "../deps.js";
import { fakeChecker } from "../test-support/fake-checker.js";
import { pgliteDatabase } from "../test-support/pglite-database.js";

const PROJECT = "https://abcdefghijklmnopqrst.supabase.co";
const clock: Clock = { now: () => instant(Date.now()) };

let db: PGlite;
let app: Hono;
let ws: SeededWorkspace;
let other: SeededWorkspace;
let operator: string;
let sign: (sub: string, aal: "aal1" | "aal2") => Promise<string>;

async function call(
  user: string,
  method: string,
  path: string,
  options: { body?: unknown; session?: string; aal?: "aal1" | "aal2"; workspace?: string } = {},
): Promise<Response> {
  const headers: Record<string, string> = {
    authorization: `Bearer ${await sign(user, options.aal ?? "aal2")}`,
  };
  if (options.session !== undefined) headers[v1.CONSOLE_SESSION_HEADER] = options.session;
  if (options.workspace !== undefined) headers[v1.WORKSPACE_HEADER] = options.workspace;
  if (options.body !== undefined) headers["content-type"] = "application/json";
  return app.request(path, {
    method,
    headers,
    ...(options.body === undefined ? {} : { body: JSON.stringify(options.body) }),
  });
}

const code = async (res: Response) => errorResponse.parse(await res.json()).error;

async function session(user = operator): Promise<string> {
  const res = await call(user, "POST", "/v1/console/sessions");
  expect(res.status).toBe(201);
  return v1.consoleSessionResponse.parse(await res.json()).sessionId;
}

beforeAll(async () => {
  db = await freshDatabase();
  ws = await seedWorkspace(db, "Kola Foods");
  other = await seedWorkspace(db, "Ada Stores");
  operator = randomUUID();
  await db.query("insert into auth.users (id) values ($1)", [operator]);
  await db.query("insert into operators (user_id) values ($1)", [operator]);

  const keys = await generateKeyPair("ES256", { extractable: true });
  const jwk = { ...(await exportJWK(keys.publicKey)), kid: "t1", alg: "ES256" };
  sign = (sub, aal) => {
    const nowS = Math.floor(Date.now() / 1000);
    return new SignJWT({ role: "authenticated", aal })
      .setProtectedHeader({ alg: "ES256", kid: "t1" })
      .setSubject(sub)
      .setIssuer(`${PROJECT}/auth/v1`)
      .setAudience("authenticated")
      .setIssuedAt(nowS - 60)
      .setExpirationTime(nowS + 600)
      .sign(keys.privateKey);
  };
  const tokens = supabaseTokenVerifier({
    projectUrl: PROJECT,
    keys: createLocalJWKSet({ keys: [jwk] }),
  });
  const pg = pgliteDatabase(db);
  const wired = workerDeps(pg, systemTimer, clock, {});
  app = createApp(
    buildDeps(pg, {
      clock,
      checker: fakeChecker(),
      tokens,
      execution: wired,
      receipts: wired.verify,
    }),
  );
});

describe("console sessions (rules 45 and 46)", () => {
  it("starts only for an operator who gave the authenticator code too", async () => {
    const weak = await call(operator, "POST", "/v1/console/sessions", { aal: "aal1" });
    expect(weak.status).toBe(401);
    expect((await code(weak)).code).toBe("fresh_sign_in_required");

    const owner = await call(ws.ownerId, "POST", "/v1/console/sessions");
    expect(owner.status).toBe(403);

    const res = await call(operator, "POST", "/v1/console/sessions");
    expect(res.status).toBe(201);
    const body = v1.consoleSessionResponse.parse(await res.json());
    const hours = (Date.parse(body.expiresAt) - Date.now()) / 3_600_000;
    expect(hours).toBeGreaterThan(7.9);
    expect(hours).toBeLessThanOrEqual(8);
    expect(body.idleAfterMinutes).toBe(30);
  });

  it("needs a live session of one's own on every other request", async () => {
    const id = await session();
    expect((await call(operator, "GET", "/v1/console/overview")).status).toBe(401);
    expect(
      (await call(operator, "GET", "/v1/console/overview", { session: randomUUID() })).status,
    ).toBe(401);
    const weak = await call(operator, "GET", "/v1/console/overview", { session: id, aal: "aal1" });
    expect((await code(weak)).code).toBe("fresh_sign_in_required");
    // Someone else holding the id gets nothing.
    expect((await call(ws.ownerId, "GET", "/v1/console/overview", { session: id })).status).toBe(
      401,
    );
    expect((await call(operator, "GET", "/v1/console/overview", { session: id })).status).toBe(200);
  });

  it("ends on request, and stays ended", async () => {
    const id = await session();
    const end = await call(operator, "POST", "/v1/console/sessions/current/end", { session: id });
    expect(end.status).toBe(204);
    expect((await call(operator, "GET", "/v1/console/overview", { session: id })).status).toBe(401);
  });
  // The 8-hour and 30-minute limits are the database's: see 0029's tests.
});

describe("console reads", () => {
  it("answers the overview, with Claude spend in cents", async () => {
    await db.query(
      `insert into claude_calls (workspace_id, model, input_tokens, output_tokens, cost_micro_usd, ok)
       values ($1, 'claude', 1, 1, 1234567, true)`,
      [ws.workspaceId],
    );
    const id = await session();
    const res = await call(operator, "GET", "/v1/console/overview", { session: id });
    const body = v1.consoleOverviewResponse.parse(await res.json());
    expect(body.workspaces).toBe(2);
    expect(body.claudeSpendToday).toEqual({ minor: "123", currency: "USD" });
  });

  it("lists every workspace a page at a time, and reads one", async () => {
    const id = await session();
    const first = await call(operator, "GET", "/v1/console/workspaces?limit=1", { session: id });
    const page1 = v1.consoleWorkspacesResponse.parse(await first.json());
    expect(page1.items.map((w) => w.name)).toEqual(["Ada Stores"]);
    expect(page1.next).not.toBeNull();
    const second = await call(
      operator,
      "GET",
      `/v1/console/workspaces?limit=1&before=${page1.next ?? ""}`,
      { session: id },
    );
    const page2 = v1.consoleWorkspacesResponse.parse(await second.json());
    expect(page2).toMatchObject({ items: [{ name: "Kola Foods", members: 2 }], next: null });

    const one = await call(operator, "GET", `/v1/console/workspaces/${other.workspaceId}`, {
      session: id,
    });
    expect(v1.consoleWorkspaceItem.parse(await one.json())).toMatchObject({
      name: "Ada Stores",
      mode: "live",
      paused: false,
    });
    expect(
      (await call(operator, "GET", `/v1/console/workspaces/${randomUUID()}`, { session: id }))
        .status,
    ).toBe(404);
    expect(
      (await call(operator, "GET", "/v1/console/workspaces?before=nope", { session: id })).status,
    ).toBe(400);
  });

  it("shows the request log, operators' own included", async () => {
    const id = await session();
    await call(operator, "GET", "/v1/console/overview", { session: id });
    const res = await call(operator, "GET", "/v1/console/requests?limit=50", { session: id });
    const body = v1.apiRequestsResponse.parse(await res.json());
    expect(
      body.items.some((r) => r.caller === "operator" && r.path === "/v1/console/overview"),
    ).toBe(true);
    const filtered = await call(
      operator,
      "GET",
      `/v1/console/requests?workspaceId=${ws.workspaceId}`,
      { session: id },
    );
    const items = v1.apiRequestsResponse.parse(await filtered.json()).items;
    expect(items.every((r) => r.workspaceId === ws.workspaceId)).toBe(true);
  });
});

describe("console writes (rule 47: each one recorded)", () => {
  it("sets a workspace's audience, with a reason", async () => {
    const id = await session();
    const path = `/v1/console/workspaces/${ws.workspaceId}/audience`;
    const none = await call(operator, "POST", path, { session: id, body: { audience: "founder" } });
    expect(none.status).toBe(400);
    const res = await call(operator, "POST", path, {
      session: id,
      body: { audience: "founder", reason: "They told us on the call" },
    });
    expect(res.status).toBe(200);
    expect(v1.consoleWorkspaceItem.parse(await res.json()).audience).toBe("founder");
    const missing = await call(
      operator,
      "POST",
      `/v1/console/workspaces/${randomUUID()}/audience`,
      {
        session: id,
        body: { audience: "founder", reason: "x" },
      },
    );
    expect(missing.status).toBe(404);

    const log = await call(operator, "GET", "/v1/console/actions", { session: id });
    const actions = v1.consoleActionsResponse.parse(await log.json()).items;
    expect(actions[0]).toMatchObject({ action: "set_audience", targetId: ws.workspaceId });
  });

  it("approves and rejects key requests, without ever making a key", async () => {
    const keyCount = async () =>
      (await db.query<{ n: number }>("select count(*)::int as n from api_keys")).rows[0]?.n;
    const keysBefore = await keyCount();
    // A request is kept with the asker's sign-in email.
    await db.query("update auth.users set email = 'kola@example.com' where id = $1", [ws.ownerId]);
    const asked = await call(ws.ownerId, "POST", "/v1/key-requests", {
      workspace: ws.workspaceId,
      body: { purpose: "Our payroll agent", environment: "live", scopes: ["payments:create"] },
    });
    expect(asked.status).toBe(201);
    const inside = v1.keyRequestItem.parse(await asked.json()).id;
    const publicRes = await app.request("/v1/public/key-requests", {
      method: "POST",
      headers: { "content-type": "application/json", "x-forwarded-for": "203.0.113.9" },
      body: JSON.stringify({
        name: "Ada",
        email: "ada@example.com",
        company: "Ada Stores",
        purpose: "Try the API",
        framework: "Vercel AI SDK",
        monthlyPayments: "100_to_1000",
        callbackUrl: "https://ada.example.com/hooks",
      }),
    });
    expect(publicRes.status).toBe(202);

    const id = await session();
    const list = await call(operator, "GET", "/v1/console/key-requests?status=waiting", {
      session: id,
    });
    const waiting = v1.consoleKeyRequestsResponse.parse(await list.json()).items;
    const fromPage = waiting.find((r) => r.source === "public_page");
    expect(fromPage).toMatchObject({
      contactEmail: "ada@example.com",
      contactName: "Ada",
      company: "Ada Stores",
      workspaceId: null,
      framework: "Vercel AI SDK",
      monthlyPayments: "100_to_1000",
      callbackUrl: "https://ada.example.com/hooks",
    });
    // A request asked inside a workspace has none of the page's answers.
    expect(waiting.find((r) => r.id === inside)).toMatchObject({
      framework: null,
      monthlyPayments: null,
      callbackUrl: null,
    });

    // A public page request needs the workspace it belongs to.
    const noWorkspace = await call(
      operator,
      "POST",
      `/v1/console/key-requests/${fromPage?.id ?? ""}/approve`,
      { session: id, body: {} },
    );
    expect(noWorkspace.status).toBe(400);
    // The page asks for sandbox keys, so a live workspace can't take one.
    const live = await call(
      operator,
      "POST",
      `/v1/console/key-requests/${fromPage?.id ?? ""}/approve`,
      { session: id, body: { workspaceId: other.workspaceId } },
    );
    expect((await code(live)).message).toMatch(/not a sandbox workspace/);
    await db.query(
      `update workspaces set kind = 'sandbox', sandbox_status = 'active', daily_intent_limit = 50
       where id = $1`,
      [other.workspaceId],
    );
    const approved = await call(
      operator,
      "POST",
      `/v1/console/key-requests/${fromPage?.id ?? ""}/approve`,
      { session: id, body: { workspaceId: other.workspaceId, note: "Looks real" } },
    );
    expect(approved.status).toBe(200);
    expect(v1.consoleKeyRequestItem.parse(await approved.json())).toMatchObject({
      status: "approved",
      workspaceId: other.workspaceId,
      decisionNote: "Looks real",
      keyId: null,
    });

    const rejected = await call(operator, "POST", `/v1/console/key-requests/${inside}/reject`, {
      session: id,
      body: { reason: "Not a real business" },
    });
    expect(v1.consoleKeyRequestItem.parse(await rejected.json()).status).toBe("rejected");
    const again = await call(operator, "POST", `/v1/console/key-requests/${inside}/approve`, {
      session: id,
      body: {},
    });
    expect(again.status).toBe(409);

    expect(await keyCount()).toBe(keysBefore);
  });

  it("changes a plan's prices, with a reason", async () => {
    const id = await session();
    const res = await call(operator, "PUT", "/v1/console/plans/founder", {
      session: id,
      body: {
        monthlyPrice: { minor: "2000000", currency: "NGN" },
        perPaymentFee: { minor: "5000", currency: "NGN" },
        reason: "New year prices",
      },
    });
    expect(res.status).toBe(200);
    expect(v1.planResponse.parse(await res.json()).monthlyPrice.minor).toBe("2000000");
    const plans = await call(operator, "GET", "/v1/console/plans", { session: id });
    const items = v1.consolePlansResponse.parse(await plans.json()).items;
    expect(items.map((p) => p.audience)).toEqual(["household", "founder", "business"]);
    expect(
      (await call(operator, "PUT", "/v1/console/plans/pirates", { session: id, body: {} })).status,
    ).toBe(404);
  });
});

describe("sandbox requests, sandboxes and Claude in the console (screens 35 to 37)", () => {
  it("lists, approves and rejects sandbox requests behind the session", async () => {
    const id = await session();
    const ada = randomUUID();
    const tunde = randomUUID();
    for (const user of [ada, tunde]) {
      await db.query("insert into auth.users (id) values ($1)", [user]);
    }
    for (const [user, name] of [
      [ada, "Ada"],
      [tunde, "Tunde"],
    ] as const) {
      const res = await call(user, "POST", "/v1/account/access-request", {
        body: { name, building: "An agent that pays suppliers" },
      });
      expect(res.status).toBeLessThan(300);
    }

    expect((await call(operator, "GET", "/v1/console/sandbox-requests")).status).toBe(401);
    const waiting = v1.consoleSandboxRequestsResponse.parse(
      await (await call(operator, "GET", "/v1/console/sandbox-requests", { session: id })).json(),
    );
    const mine = waiting.items.filter((r) => r.name === "Ada" || r.name === "Tunde");
    expect(mine.map((r) => r.status)).toEqual(["waiting", "waiting"]);
    const adaReq = mine.find((r) => r.name === "Ada")!;
    const tundeReq = mine.find((r) => r.name === "Tunde")!;

    const bad = await call(operator, "GET", "/v1/console/sandbox-requests?status=pending", {
      session: id,
    });
    expect(bad.status).toBe(400);

    const approved = await call(
      operator,
      "POST",
      `/v1/console/sandbox-requests/${adaReq.id}/approve`,
      { session: id },
    );
    expect(approved.status).toBe(201);
    const made = v1.consoleSandboxApproveResponse.parse(await approved.json());
    expect(made.created).toBe(true);

    const again = await call(
      operator,
      "POST",
      `/v1/console/sandbox-requests/${adaReq.id}/approve`,
      { session: id },
    );
    expect(again.status).toBe(200);
    expect(v1.consoleSandboxApproveResponse.parse(await again.json()).workspaceId).toBe(
      made.workspaceId,
    );

    const rejected = await call(
      operator,
      "POST",
      `/v1/console/sandbox-requests/${tundeReq.id}/reject`,
      { session: id, body: { note: "Not yet" } },
    );
    expect(rejected.status).toBe(204);
    const twice = await call(
      operator,
      "POST",
      `/v1/console/sandbox-requests/${tundeReq.id}/reject`,
      { session: id, body: {} },
    );
    expect(twice.status).toBe(409);

    const done = v1.consoleSandboxRequestsResponse.parse(
      await (
        await call(operator, "GET", "/v1/console/sandbox-requests?status=rejected", {
          session: id,
        })
      ).json(),
    );
    expect(done.items.find((r) => r.id === tundeReq.id)?.note).toBe("Not yet");

    // The sandbox the approval made, and its controls.
    const list = v1.consoleSandboxesResponse.parse(
      await (await call(operator, "GET", "/v1/console/sandboxes", { session: id })).json(),
    );
    const box = list.items.find((s) => s.workspaceId === made.workspaceId)!;
    expect(box.status).toBe("active");
    expect(box.claudeSpendMonth).toEqual({ minor: "0", currency: "USD" });

    const pause = await call(operator, "POST", `/v1/console/sandboxes/${box.workspaceId}/pause`, {
      session: id,
    });
    expect(pause.status).toBe(204);
    const limit = await call(operator, "POST", `/v1/console/sandboxes/${box.workspaceId}/limit`, {
      session: id,
      body: { dailyLimit: 20 },
    });
    expect(limit.status).toBe(204);
    const tooMany = await call(operator, "POST", `/v1/console/sandboxes/${box.workspaceId}/limit`, {
      session: id,
      body: { dailyLimit: 501 },
    });
    expect(tooMany.status).toBe(400);
    const after = v1.consoleSandboxesResponse
      .parse(await (await call(operator, "GET", "/v1/console/sandboxes", { session: id })).json())
      .items.find((s) => s.workspaceId === made.workspaceId)!;
    expect(after.status).toBe("paused");
    expect(after.dailyLimit).toBe(20);

    const missing = await call(operator, "POST", `/v1/console/sandboxes/${randomUUID()}/resume`, {
      session: id,
    });
    expect(missing.status).toBe(404);

    // Every write is in the operator's action log (rule 47).
    const actions = v1.consoleActionsResponse.parse(
      await (await call(operator, "GET", "/v1/console/actions", { session: id })).json(),
    );
    expect(actions.items.length).toBeGreaterThanOrEqual(4);
  });

  it("reads and changes the Claude limit in US cents", async () => {
    const id = await session();
    expect((await call(operator, "GET", "/v1/console/claude")).status).toBe(401);

    const set = await call(operator, "PUT", "/v1/console/claude", {
      session: id,
      body: { monthlyLimit: { minor: "2500", currency: "USD" }, checksEnabled: false },
    });
    expect(set.status).toBe(200);
    const body = v1.consoleClaudeResponse.parse(await set.json());
    expect(body.monthlyLimit).toEqual({ minor: "2500", currency: "USD" });
    expect(body.checksEnabled).toBe(false);

    const read = v1.consoleClaudeResponse.parse(
      await (await call(operator, "GET", "/v1/console/claude", { session: id })).json(),
    );
    expect(read.monthlyLimit.minor).toBe("2500");

    const nothing = await call(operator, "PUT", "/v1/console/claude", { session: id, body: {} });
    expect(nothing.status).toBe(400);
    const tooMuch = await call(operator, "PUT", "/v1/console/claude", {
      session: id,
      body: { monthlyLimit: { minor: "1000001", currency: "USD" } },
    });
    expect(tooMuch.status).toBe(400);

    await call(operator, "PUT", "/v1/console/claude", {
      session: id,
      body: { monthlyLimit: { minor: "1000", currency: "USD" }, checksEnabled: true },
    });
  });

  it("refuses a person who is not an operator, even with a session header", async () => {
    const res = await call(ws.ownerId, "GET", "/v1/console/sandboxes", { session: randomUUID() });
    expect(res.status).toBe(401);
  });
});

describe("payments in the console (screen 58)", () => {
  it("counts and lists payments with no amount and no payee name", async () => {
    const id = await session();
    const counts = await call(operator, "GET", "/v1/console/payments/counts?days=7", {
      session: id,
    });
    expect(counts.status).toBe(200);
    const c = v1.consolePaymentCountsResponse.parse(await counts.json());
    expect(c.days).toBe(7);
    expect(c.items.map((w) => w.name).sort()).toEqual(["Ada Stores", "Kola Foods"]);
    expect(
      (await call(operator, "GET", "/v1/console/payments/counts?days=9", { session: id })).status,
    ).toBe(400);

    const list = await call(
      operator,
      "GET",
      `/v1/console/payments?workspaceId=${ws.workspaceId}&limit=2`,
      { session: id },
    );
    expect(list.status).toBe(200);
    const raw = (await list.json()) as { items: Record<string, unknown>[]; next: string | null };
    const page = v1.consolePaymentsResponse.parse(raw);
    expect(page.items).toHaveLength(2);
    expect(page.next).not.toBeNull();
    for (const item of raw.items) {
      expect(item).not.toHaveProperty("amount");
      expect(item).not.toHaveProperty("payee");
      expect(item).not.toHaveProperty("task");
    }
    const transfer = page.items.find((p) => p.id === ws.transferIntentId);
    if (transfer !== undefined) expect(transfer.accountLast4).toMatch(/^\d{4}$/);
  });

  it("opens one payment only with a reason, and the log keeps it", async () => {
    const id = await session();
    const path = `/v1/console/payments/${ws.transferIntentId}/open`;
    const noSession = await call(operator, "POST", path, {
      body: { reason: "Kola Foods asked about order 4821" },
    });
    expect(noSession.status).toBe(401);
    expect((await call(operator, "GET", "/v1/console/payments")).status).toBe(401);
    const short = await call(operator, "POST", path, { session: id, body: { reason: "look" } });
    expect(short.status).toBe(400);

    const res = await call(operator, "POST", path, {
      session: id,
      body: { reason: "Kola Foods asked about order 4821" },
    });
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("no-store");
    const opened = v1.consoleOpenedPaymentResponse.parse(await res.json());
    expect(opened.amount).toEqual({ minor: "350000", currency: "NGN" });
    expect(opened.payee).toMatchObject({ kind: "bank_account", label: "Rider: Emeka O." });

    const actions = v1.consoleActionsResponse.parse(
      await (await call(operator, "GET", "/v1/console/actions?limit=1", { session: id })).json(),
    );
    expect(actions.items[0]).toMatchObject({
      action: "open_payment",
      targetId: ws.transferIntentId,
      details: { reason: "Kola Foods asked about order 4821" },
    });

    const missing = await call(operator, "POST", `/v1/console/payments/${randomUUID()}/open`, {
      session: id,
      body: { reason: "Kola Foods asked about order 4821" },
    });
    expect(missing.status).toBe(404);
    const outsider = await call(ws.ownerId, "POST", path, {
      session: id,
      body: { reason: "Kola Foods asked about order 4821" },
    });
    expect([401, 403]).toContain(outsider.status);
  });
});
