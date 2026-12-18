/**
 * Sandbox access and the admin console through the API (ADR 0014, 2.2;
 * ADR 0015): asking, approving, the owner's key, the Claude meter, the daily
 * limit, the off switch, pause and remove, and refusing everyone else.
 */
import { randomUUID } from "node:crypto";
import { supabaseTokenVerifier } from "@ase/adapters";
import {
  accountResponse,
  adminOverviewResponse,
  adminRequestsResponse,
  adminSandboxesResponse,
  agentsResponse,
  errorResponse,
  intentResponse,
  newKeyResponse,
} from "@ase/contracts";
import { freshDatabase, seedWorkspace, type SeededWorkspace } from "@ase/db/test-support";
import type { PGlite } from "@electric-sql/pglite";
import type { Hono } from "hono";
import { SignJWT, createLocalJWKSet, exportJWK, generateKeyPair } from "jose";
import { beforeAll, describe, expect, it } from "vitest";
import { createApp } from "../create-app.js";
import { buildDeps } from "../deps.js";
import { fakeChecker, type FakeChecker } from "../test-support/fake-checker.js";
import { pgliteDatabase } from "../test-support/pglite-database.js";

const PROJECT = "https://abcdefghijklmnopqrst.supabase.co";
const operator = randomUUID();
const asker = randomUUID();
const later = randomUUID();

let db: PGlite;
let app: Hono;
let live: SeededWorkspace;
let checker: FakeChecker;
let sign: (sub: string) => Promise<string>;
let sandboxId: string;
let agentKey: string;

const person = async (user: string | null, path: string, init: RequestInit = {}) => {
  const headers = new Headers(init.headers);
  if (user !== null) headers.set("authorization", `Bearer ${await sign(user)}`);
  if (init.body !== undefined) headers.set("content-type", "application/json");
  return app.request(`/v1${path}`, { ...init, headers });
};
const post = (user: string, path: string, body: unknown = {}) =>
  person(user, path, { method: "POST", body: JSON.stringify(body) });
const code = async (res: Response) => errorResponse.parse(await res.json()).error.code;

let asked = 0;
/** Each ask has its own task, so no earlier verdict is reused from the cache. */
const spend = (minor = "2000") =>
  app.request("/v1/intents", {
    method: "POST",
    headers: {
      authorization: `Bearer ${agentKey}`,
      "content-type": "application/json",
      "idempotency-key": randomUUID(),
    },
    body: JSON.stringify({
      rail: "card",
      amount: { minor, currency: "USD" },
      merchant: "vercel.com",
      task: `Pay for hosting, invoice ${++asked}`,
      reason: "The bookkeeping app runs on Vercel",
    }),
  });

const overview = async () =>
  adminOverviewResponse.parse(await (await person(operator, "/admin/overview")).json());

beforeAll(async () => {
  db = await freshDatabase({ nightPayments: true });
  live = await seedWorkspace(db, "Live");
  for (const id of [operator, asker, later]) {
    await db.query("insert into auth.users (id) values ($1)", [id]);
  }
  await db.query("insert into operators (user_id) values ($1)", [operator]);
  const keys = await generateKeyPair("ES256", { extractable: true });
  const jwk = { ...(await exportJWK(keys.publicKey)), kid: "t1", alg: "ES256" };
  sign = (sub) =>
    new SignJWT({ role: "authenticated", email: `${sub.slice(0, 8)}@example.com` })
      .setProtectedHeader({ alg: "ES256", kid: "t1" })
      .setSubject(sub)
      .setIssuer(`${PROJECT}/auth/v1`)
      .setAudience("authenticated")
      .setIssuedAt()
      .setExpirationTime("10m")
      .sign(keys.privateKey);
  checker = fakeChecker();
  const tokens = supabaseTokenVerifier({
    projectUrl: PROJECT,
    keys: createLocalJWKSet({ keys: [jwk] }),
  });
  app = createApp(buildDeps(pgliteDatabase(db), { checker, tokens }));
});

describe("asking for a sandbox", () => {
  it("needs a sign-in, but not a workspace", async () => {
    expect((await person(null, "/account")).status).toBe(401);
    const res = await person(asker, "/account");
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(accountResponse.parse(await res.json())).toMatchObject({
      userId: asker,
      email: `${asker.slice(0, 8)}@example.com`,
      operator: false,
      membership: null,
      request: null,
    });
  });

  it("refuses a request with no name or an over-long plan", async () => {
    const empty = await post(asker, "/account/access-request", { name: " ", building: "x" });
    expect(empty.status).toBe(400);
    const long = await post(asker, "/account/access-request", {
      name: "Ada",
      building: "x".repeat(501),
    });
    expect(long.status).toBe(400);
  });

  it("takes one request, and says so when asked again", async () => {
    const res = await post(asker, "/account/access-request", {
      name: "Ada Obi",
      building: "A bookkeeping agent that pays our software bills",
      company: "Ledgerly",
    });
    expect(res.status).toBe(201);
    expect(accountResponse.parse(await res.json()).request?.status).toBe("pending");
    const again = await post(asker, "/account/access-request", { name: "Ada", building: "x" });
    expect(again.status).toBe(409);
  });
});

describe("the admin console", () => {
  it("refuses anyone who is not an operator, members included", async () => {
    for (const user of [asker, live.ownerId]) {
      const res = await person(user, "/admin/overview");
      expect(res.status).toBe(403);
      expect(await code(res)).toBe("forbidden");
    }
    expect((await post(asker, "/admin/settings", { checksEnabled: false })).status).toBe(403);
  });

  it("counts sign-ins and requests, and starts at a $10 Claude limit", async () => {
    await person(operator, "/account");
    const o = await overview();
    expect(o).toMatchObject({ pending: 1, requests: 1, limitMicroUsd: 10_000_000 });
    expect(o.signedIn).toBeGreaterThanOrEqual(2);
    expect(o.checksEnabled).toBe(true);
  });

  it("lists the queue and approves a request once", async () => {
    const queue = adminRequestsResponse.parse(
      await (await person(operator, "/admin/requests")).json(),
    );
    expect(queue.items).toHaveLength(1);
    const id = queue.items[0]!.id;
    expect(queue.items[0]).toMatchObject({ name: "Ada Obi", company: "Ledgerly" });
    const first = await post(operator, `/admin/requests/${id}/approve`);
    expect(first.status).toBe(201);
    const second = await post(operator, `/admin/requests/${id}/approve`);
    expect(second.status).toBe(200);
    expect(((await second.json()) as { created: boolean }).created).toBe(false);
    expect((await post(operator, `/admin/requests/${id}/reject`)).status).toBe(409);
    expect((await post(operator, `/admin/requests/not-a-uuid/approve`)).status).toBe(404);
  });

  it("shows the new sandbox", async () => {
    const list = adminSandboxesResponse.parse(
      await (await person(operator, "/admin/sandboxes")).json(),
    );
    expect(list.items).toHaveLength(1);
    expect(list.items[0]).toMatchObject({ status: "active", dailyLimit: 50 });
    sandboxId = list.items[0]!.workspaceId;
  });
});

describe("the sandbox owner's key", () => {
  it("the asker is now the owner, and makes the key their agent will use", async () => {
    const account = accountResponse.parse(await (await person(asker, "/account")).json());
    expect(account.membership).toEqual({ workspaceId: sandboxId, role: "owner" });
    const agents = agentsResponse.parse(await (await person(asker, "/member/agents")).json());
    expect(agents.items).toHaveLength(1);
    const res = await post(asker, `/member/agents/${agents.items[0]!.id}/key`);
    expect(res.status).toBe(201);
    const made = newKeyResponse.parse(await res.json());
    expect(made.key).toMatch(/^ase_sk_[A-Za-z0-9]{12}_[A-Za-z0-9]{32}$/);
    agentKey = made.key;
    const budget = await app.request("/v1/budget", {
      headers: { authorization: `Bearer ${agentKey}` },
    });
    expect(budget.status).toBe(200);
  });

  it("an approver cannot make keys, and nobody can key another workspace's agent", async () => {
    const agents = agentsResponse.parse(await (await person(asker, "/member/agents")).json());
    const res = await post(live.approverId, `/member/agents/${agents.items[0]!.id}/key`);
    expect(res.status).toBe(403);
    const other = await post(live.ownerId, `/member/agents/${agents.items[0]!.id}/key`);
    expect(other.status).toBe(404);
  });
});

describe("Claude spend and the sandbox limits", () => {
  it("meters every Claude check: tokens and cost", async () => {
    const res = await spend();
    expect(res.status).toBe(201);
    const body = intentResponse.parse(await res.json());
    expect(body.decision?.checks.find((c) => c.rule === "intent_match")?.outcome).toBe("pass");
    const o = await overview();
    expect(o.callsMonth).toBe(1);
    expect(o.inputTokensMonth).toBe(400);
    expect(o.outputTokensMonth).toBe(60);
    expect(o.costMonthMicroUsd).toBe(70);
    expect(o.sandboxCostMonthMicroUsd).toBe(70);
  });

  it("refuses past the daily limit with 429", async () => {
    expect(
      (await post(operator, `/admin/sandboxes/${sandboxId}/limit`, { limit: 501 })).status,
    ).toBe(400);
    expect((await post(operator, `/admin/sandboxes/${sandboxId}/limit`, { limit: 1 })).status).toBe(
      200,
    );
    const res = await spend();
    expect(res.status).toBe(429);
    expect(await code(res)).toBe("rate_limited");
    expect(Number(res.headers.get("retry-after"))).toBeGreaterThan(0);
    await post(operator, `/admin/sandboxes/${sandboxId}/limit`, { limit: 50 });
  });

  it("with checks switched off, a person decides and Claude is not asked", async () => {
    const off = await post(operator, "/admin/settings", { checksEnabled: false });
    expect(await off.json()).toEqual({ limitMicroUsd: 10_000_000, checksEnabled: false });
    const before = checker.calls;
    const intent = intentResponse.parse(await (await spend()).json());
    expect(checker.calls).toBe(before);
    expect(intent.status).toBe("awaiting_approval");
    expect(intent.decision?.checks.find((c) => c.rule === "intent_match")?.code).toBe(
      "intent_paused",
    );
    await post(operator, "/admin/settings", { checksEnabled: true });
  });

  it("past the monthly limit, the same: a person decides", async () => {
    await post(operator, "/admin/settings", { limitMicroUsd: 70 });
    const before = checker.calls;
    const intent = intentResponse.parse(await (await spend()).json());
    expect(checker.calls).toBe(before);
    expect(intent.status).toBe("awaiting_approval");
    const back = await post(operator, "/admin/settings", { limitMicroUsd: 10_000_000 });
    expect(((await back.json()) as { limitMicroUsd: number }).limitMicroUsd).toBe(10_000_000);
  });

  it("refuses a negative limit", async () => {
    expect((await post(operator, "/admin/settings", { limitMicroUsd: -1 })).status).toBe(400);
  });
});

describe("pause and remove", () => {
  it("a paused sandbox's agent is refused until it is resumed", async () => {
    expect((await post(operator, `/admin/sandboxes/${sandboxId}/pause`)).status).toBe(200);
    const res = await spend();
    expect(res.status).toBe(403);
    expect(errorResponse.parse(await res.json()).error.message).toMatch(/paused/);
    await post(operator, `/admin/sandboxes/${sandboxId}/resume`);
    expect((await spend()).status).toBe(201);
  });

  it("a removed sandbox is gone for its agent and its people", async () => {
    expect((await post(operator, `/admin/sandboxes/${sandboxId}/remove`)).status).toBe(200);
    expect((await spend()).status).toBe(403);
    expect((await person(asker, "/member/me")).status).toBe(403);
    expect((await post(operator, `/admin/sandboxes/${sandboxId}/resume`)).status).toBe(404);
  });
});

describe("rejecting", () => {
  it("records the note, and the person may ask again after 30 days", async () => {
    await post(later, "/account/access-request", { name: "Tunde", building: "A travel agent" });
    const queue = adminRequestsResponse.parse(
      await (await person(operator, "/admin/requests")).json(),
    );
    const id = queue.items.find((r) => r.name === "Tunde")!.id;
    expect((await post(operator, `/admin/requests/${id}/reject`, { note: "Not yet" })).status).toBe(
      200,
    );
    const account = accountResponse.parse(await (await person(later, "/account")).json());
    expect(account.request?.status).toBe("rejected");
    const days = (Date.parse(account.askAgainAt ?? "") - Date.now()) / 86_400_000;
    expect(days).toBeGreaterThan(29.9);
    expect(
      (await post(later, "/account/access-request", { name: "T", building: "x" })).status,
    ).toBe(409);
  });
});
