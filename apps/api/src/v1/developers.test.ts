/**
 * Developers (ADR 0018, 4.9; migrations 0027 and 0033) against a real
 * schema: owners and developers ask for keys, you approve in the console,
 * then an owner or developer makes the key and sees it once. Only owners
 * rotate and revoke. The public form is counted per address and hour.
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
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { beforeAll, describe, expect, it } from "vitest";
import { createApp } from "../create-app.js";
import { buildDeps } from "../deps.js";
import { fakeChecker } from "../test-support/fake-checker.js";
import { pgliteDatabase } from "../test-support/pglite-database.js";

const PROJECT = "https://abcdefghijklmnopqrst.supabase.co";
const clock: Clock = { now: () => instant(Date.now()) };

let db: PGlite;
let app: Hono;
let live: SeededWorkspace;
let sandbox: SeededWorkspace;
let liveDev: string;
let payer: string;
let sandboxDev: string;
let operator: string;
let sign: (sub: string) => Promise<string>;

async function call(
  user: string,
  method: string,
  path: string,
  body?: unknown,
  ws: SeededWorkspace = live,
): Promise<Response> {
  const headers: Record<string, string> = {
    authorization: `Bearer ${await sign(user)}`,
    [v1.WORKSPACE_HEADER]: ws.workspaceId,
  };
  if (body !== undefined) headers["content-type"] = "application/json";
  return app.request(path, {
    method,
    headers,
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
}

const code = async (res: Response) => errorResponse.parse(await res.json()).error;

async function person(email: string): Promise<string> {
  const id = randomUUID();
  await db.query("insert into auth.users (id, email) values ($1, $2)", [id, email]);
  return id;
}

async function join(ws: SeededWorkspace, role: string, email: string): Promise<string> {
  const id = await person(email);
  await db.query("insert into members (workspace_id, user_id, role) values ($1, $2, $3)", [
    ws.workspaceId,
    id,
    role,
  ]);
  return id;
}

const alnum = (n: number) =>
  randomBytes(n * 2)
    .toString("base64")
    .replace(/[^A-Za-z0-9]/g, "")
    .slice(0, n);

/** An agent key straight into the database, to show agent keys get 403. */
async function agentKey(ws: SeededWorkspace): Promise<string> {
  const twelve = alnum(12);
  const key = `ase_sk_${twelve}_${alnum(32)}`;
  await db.query(
    `insert into api_keys (workspace_id, agent_id, key_prefix, key_hash, environment, scopes)
     values ($1, $2, $3, $4, 'live', array['payments:create'])`,
    [ws.workspaceId, ws.agentId, `ase_${twelve}`, createHash("sha256").update(key).digest("hex")],
  );
  return key;
}

const ask = async (user: string, environment: string, ws: SeededWorkspace = live) =>
  call(
    user,
    "POST",
    "/v1/key-requests",
    {
      purpose: "Pays suppliers",
      environment,
      scopes: ["payments:create", "receipts:read"],
    },
    ws,
  );

const asked = async (user: string, environment: string, ws: SeededWorkspace = live) => {
  const res = await ask(user, environment, ws);
  expect(res.status).toBe(201);
  return v1.keyRequestItem.parse(await res.json());
};

const decide = (requestId: string, approve: boolean, note: string | null = null) =>
  db.query("select app.admin_decide_key_request($1, $2, $3, null, $4)", [
    operator,
    requestId,
    approve,
    note,
  ]);

const keysOf = async (user: string, ws: SeededWorkspace = live) => {
  const res = await call(user, "GET", "/v1/keys", undefined, ws);
  expect(res.status).toBe(200);
  return v1.keysResponse.parse(await res.json()).items;
};

const SITE_KEY = "test-site-key-not-a-secret-0123456789";

const publicAsk = (
  address: string,
  body: unknown = undefined,
  extra: Record<string, string> = {},
) =>
  app.request("/v1/public/key-requests", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "x-forwarded-for": `${address}, 10.0.0.1`,
      ...extra,
    },
    body: JSON.stringify(
      body ?? {
        name: "Ada",
        email: "Ada@Example.com",
        purpose: "Try the sandbox",
        framework: "Claude Agent SDK",
        monthlyPayments: "under_100",
      },
    ),
  });

beforeAll(async () => {
  db = await freshDatabase();
  live = await seedWorkspace(db, "Kola Foods");
  sandbox = await seedWorkspace(db, "Kola Foods sandbox");
  await db.query(
    `update workspaces set kind = 'sandbox', sandbox_status = 'active', daily_intent_limit = 50
     where id = $1`,
    [sandbox.workspaceId],
  );
  for (const ws of [live, sandbox]) {
    await db.query("update auth.users set email = $2 where id = $1", [
      ws.ownerId,
      `owner-${ws.workspaceId.slice(0, 8)}@example.com`,
    ]);
  }
  liveDev = await join(live, "developer", "dev@example.com");
  payer = await join(live, "payer", "payer@example.com");
  sandboxDev = await join(sandbox, "developer", "sandbox-dev@example.com");
  operator = await person("ops@example.com");
  await db.query("insert into operators (user_id) values ($1)", [operator]);

  const keys = await generateKeyPair("ES256", { extractable: true });
  const jwk = { ...(await exportJWK(keys.publicKey)), kid: "t1", alg: "ES256" };
  sign = (sub) => {
    const nowS = Math.floor(Date.now() / 1000);
    return new SignJWT({ role: "authenticated" })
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
    null,
    SITE_KEY,
  );
});

describe("POST /v1/key-requests", () => {
  it("lets an owner ask for a key of the workspace's own kind", async () => {
    const r = await asked(live.ownerId, "live");
    expect(r).toMatchObject({ status: "waiting", source: "app", environment: "live", keyId: null });
    const res = await ask(live.ownerId, "sandbox");
    expect(res.status).toBe(409);
    expect((await code(res)).code).toBe("conflict");
  });

  it("keeps developers to sandbox and others out", async () => {
    expect((await ask(liveDev, "live")).status).toBe(403);
    expect((await ask(payer, "live")).status).toBe(403);
    expect((await asked(sandboxDev, "sandbox", sandbox)).environment).toBe("sandbox");
  });

  it("checks the body", async () => {
    const res = await call(live.ownerId, "POST", "/v1/key-requests", {
      agentName: "Old shape",
      purpose: "x",
      environment: "live",
      scopes: ["payments:create"],
    });
    expect(res.status).toBe(400);
    expect((await code(res)).code).toBe("validation_failed");
  });
});

describe("GET /v1/key-requests", () => {
  it("pages this workspace's requests, newest first", async () => {
    const other = await seedWorkspace(db, "Other Ltd");
    await db.query("update auth.users set email = 'o@example.com' where id = $1", [other.ownerId]);
    await asked(other.ownerId, "live", other);
    await asked(live.ownerId, "live");
    await asked(live.ownerId, "live");
    const first = await call(live.ownerId, "GET", "/v1/key-requests?limit=2");
    expect(first.status).toBe(200);
    const page1 = v1.keyRequestsResponse.parse(await first.json());
    expect(page1.items).toHaveLength(2);
    expect(page1.next).not.toBeNull();
    const second = await call(
      live.ownerId,
      "GET",
      `/v1/key-requests?limit=50&before=${page1.next ?? ""}`,
    );
    const page2 = v1.keyRequestsResponse.parse(await second.json());
    const all = [...page1.items, ...page2.items];
    const ids = all.map((r) => r.id);
    expect(new Set(ids).size).toBe(ids.length);
    const rows = await db.query<{ n: number }>(
      "select count(*)::int as n from key_requests where workspace_id = $1",
      [live.workspaceId],
    );
    expect(all).toHaveLength(rows.rows[0]?.n ?? -1);
    expect((await call(payer, "GET", "/v1/key-requests")).status).toBe(403);
    const bad = await call(live.ownerId, "GET", "/v1/key-requests?before=yesterday");
    expect(bad.status).toBe(400);
  });
});

describe("making, rotating and revoking a key", () => {
  it("makes the key once from an approved request and shows it once", async () => {
    const r = await asked(live.ownerId, "live");
    const body = { agentId: live.agentId, limitPerPayment: { minor: "5000000", currency: "NGN" } };
    const waiting = await call(live.ownerId, "POST", `/v1/key-requests/${r.id}/key`, body);
    expect(waiting.status).toBe(409);

    await decide(r.id, true, "Looks fine");
    const noAgent = await call(live.ownerId, "POST", `/v1/key-requests/${r.id}/key`, {
      agentId: randomUUID(),
    });
    expect(noAgent.status).toBe(400);
    expect((await code(noAgent)).code).toBe("validation_failed");
    expect((await call(payer, "POST", `/v1/key-requests/${r.id}/key`, body)).status).toBe(403);

    const res = await call(live.ownerId, "POST", `/v1/key-requests/${r.id}/key`, body);
    expect(res.status).toBe(201);
    expect(res.headers.get("cache-control")).toBe("no-store");
    const made = v1.newKeyResponse.parse(await res.json());
    expect(made.secret.startsWith("ase_sk_")).toBe(true);
    expect(made.key).toMatchObject({
      agentId: live.agentId,
      environment: "live",
      scopes: ["payments:create", "receipts:read"],
      limitPerPayment: { minor: "5000000", currency: "NGN" },
      limitPerDay: null,
      lastUsedAt: null,
      revokedAt: null,
    });
    const stored = await db.query<{ key_hash: string }>(
      "select key_hash from api_keys where id = $1",
      [made.key.id],
    );
    expect(stored.rows[0]?.key_hash).toBe(createHash("sha256").update(made.secret).digest("hex"));

    const listed = await keysOf(live.ownerId);
    expect(listed.find((k) => k.id === made.key.id)).toMatchObject({ prefix: made.key.prefix });
    expect(JSON.stringify(listed)).not.toContain(made.secret);

    const again = await call(live.ownerId, "POST", `/v1/key-requests/${r.id}/key`, body);
    expect(again.status).toBe(409);
    const page = v1.keyRequestsResponse.parse(
      await (await call(live.ownerId, "GET", "/v1/key-requests")).json(),
    );
    expect(page.items.find((i) => i.id === r.id)).toMatchObject({
      status: "approved",
      decisionNote: "Looks fine",
      keyId: made.key.id,
    });
  });

  it("lets a developer make sandbox keys but not rotate or revoke them", async () => {
    const r = await asked(sandboxDev, "sandbox", sandbox);
    await decide(r.id, true);
    const res = await call(
      sandboxDev,
      "POST",
      `/v1/key-requests/${r.id}/key`,
      { agentId: sandbox.agentId },
      sandbox,
    );
    expect(res.status).toBe(201);
    const made = v1.newKeyResponse.parse(await res.json());
    for (const action of ["rotate", "revoke"]) {
      const out = await call(
        sandboxDev,
        "POST",
        `/v1/keys/${made.key.id}/${action}`,
        undefined,
        sandbox,
      );
      expect(out.status).toBe(403);
    }
    expect((await keysOf(sandboxDev, sandbox)).map((k) => k.id)).toContain(made.key.id);
  });

  it("rotates to a new key, keeps the old one until it is revoked, and revokes once", async () => {
    const r = await asked(live.ownerId, "live");
    await decide(r.id, true);
    const first = v1.newKeyResponse.parse(
      await (
        await call(live.ownerId, "POST", `/v1/key-requests/${r.id}/key`, {
          agentId: live.agentId,
        })
      ).json(),
    );
    const rotated = await call(live.ownerId, "POST", `/v1/keys/${first.key.id}/rotate`);
    expect(rotated.status).toBe(201);
    const second = v1.newKeyResponse.parse(await rotated.json());
    expect(second.key.prefix).not.toBe(first.key.prefix);
    expect(second.secret).not.toBe(first.secret);
    const both = await keysOf(live.ownerId);
    expect(both.find((k) => k.id === first.key.id)?.revokedAt).toBeNull();

    const revoked = await call(live.ownerId, "POST", `/v1/keys/${first.key.id}/revoke`);
    expect(revoked.status).toBe(200);
    const once = v1.keyItem.parse(await revoked.json());
    expect(once.revokedAt).not.toBeNull();
    const twice = v1.keyItem.parse(
      await (await call(live.ownerId, "POST", `/v1/keys/${first.key.id}/revoke`)).json(),
    );
    expect(twice.revokedAt).toBe(once.revokedAt);
    const dead = await call(live.ownerId, "POST", `/v1/keys/${first.key.id}/rotate`);
    expect(dead.status).toBe(409);
    expect((await call(live.ownerId, "POST", `/v1/keys/${randomUUID()}/revoke`)).status).toBe(404);
  });

  it("gives an agent key 403", async () => {
    const key = await agentKey(live);
    const res = await app.request("/v1/keys", {
      headers: { authorization: `Bearer ${key}`, [v1.WORKSPACE_HEADER]: live.workspaceId },
    });
    expect(res.status).toBe(403);
  });
});

describe("POST /v1/public/key-requests", () => {
  it("takes a request with no sign-in and stores it for the console", async () => {
    const res = await publicAsk("203.0.113.1");
    expect(res.status).toBe(202);
    expect(v1.publicKeyRequestResponse.parse(await res.json())).toEqual({ received: true });
    const rows = await db.query<{ workspace_id: string | null; email: string; source: string }>(
      "select workspace_id, email, source from key_requests where source = 'public_page'",
    );
    expect(rows.rows).toEqual([
      { workspace_id: null, email: "ada@example.com", source: "public_page" },
    ]);
    const stored = await db.query<{ n: number }>(
      "select count(*)::int as n from public_request_hours where address_hash = $1",
      [createHash("sha256").update("203.0.113.1").digest("hex")],
    );
    expect(stored.rows[0]?.n).toBe(1);
  });

  it("allows five an hour from one address", async () => {
    for (let i = 0; i < 5; i += 1) expect((await publicAsk("203.0.113.9")).status).toBe(202);
    const sixth = await publicAsk("203.0.113.9");
    expect(sixth.status).toBe(429);
    expect(sixth.headers.get("retry-after")).toBe("3600");
    expect((await code(sixth)).code).toBe("rate_limited");
    expect((await publicAsk("203.0.113.10")).status).toBe(202);
  });

  it("checks the body", async () => {
    const res = await publicAsk("203.0.113.20", { name: "Ada", email: "not-an-email" });
    expect(res.status).toBe(400);
  });

  it("keeps the framework, the payments band and an https callback", async () => {
    const base = {
      name: "Bisi",
      email: "bisi@example.com",
      purpose: "Pay riders from our dispatch agent",
      framework: "  LangGraph  ",
      monthlyPayments: "1000_to_10000",
    };
    const plain = await publicAsk("203.0.113.30", {
      ...base,
      callbackUrl: "http://bisi.example.com/ase",
    });
    expect(plain.status).toBe(400);
    const band = await publicAsk("203.0.113.30", { ...base, monthlyPayments: "lots" });
    expect(band.status).toBe(400);
    const noFramework = { ...base, framework: undefined };
    expect((await publicAsk("203.0.113.30", noFramework)).status).toBe(400);

    const ok = await publicAsk("203.0.113.30", {
      ...base,
      callbackUrl: "https://bisi.example.com/ase",
    });
    expect(ok.status).toBe(202);
    const rows = await db.query<{
      framework: string;
      monthly_payments: string;
      callback_url: string;
      environment: string;
    }>(
      `select framework, monthly_payments, callback_url, environment
         from key_requests where email = 'bisi@example.com'`,
    );
    expect(rows.rows).toEqual([
      {
        framework: "LangGraph",
        monthly_payments: "1000_to_10000",
        callback_url: "https://bisi.example.com/ase",
        environment: "sandbox",
      },
    ]);
  });

  it("limits the website's visitors one by one, but only with the site key", async () => {
    const site = "198.51.100.7"; // the website's own server
    const as = (visitor: string, key = SITE_KEY) =>
      publicAsk(site, undefined, { "x-ase-site-key": key, "x-ase-visitor": visitor });
    for (let i = 0; i < 5; i += 1) expect((await as("203.0.113.40")).status).toBe(202);
    expect((await as("203.0.113.40")).status).toBe(429);
    // Another visitor through the same website is not held back.
    expect((await as("203.0.113.41")).status).toBe(202);
    // A wrong key falls back to the caller's own address.
    for (let i = 0; i < 5; i += 1) expect((await as("203.0.113.42", "wrong")).status).toBe(202);
    expect((await as("203.0.113.43", "wrong")).status).toBe(429);
  });

  it("leaves the callback empty when none is given", async () => {
    expect((await publicAsk("203.0.113.31")).status).toBe(202);
    const rows = await db.query<{ callback_url: string | null }>(
      "select callback_url from key_requests where source = 'public_page' order by created_at desc limit 1",
    );
    expect(rows.rows[0]?.callback_url).toBeNull();
  });
});

describe("agents (screen 27)", () => {
  it("lists agents without the desk or any key, and lets only owners disconnect one", async () => {
    const ws = await seedWorkspace(db, "Agents only");
    const viewer = await join(ws, "finance_viewer", "agents-viewer@example.com");
    const dev = await join(ws, "developer", "agents-dev@example.com");
    await agentKey(ws);
    const list = async (user: string) => {
      const res = await call(user, "GET", "/v1/agents", undefined, ws);
      expect(res.status).toBe(200);
      expect(res.headers.get("cache-control")).toBe("no-store");
      return v1.agentsResponse.parse(await res.json()).items;
    };

    const before = await list(ws.ownerId);
    expect(before.map((a) => a.id)).toEqual([ws.agentId]);
    expect(before[0]?.activeKeys).toBeGreaterThanOrEqual(2);
    expect(JSON.stringify(before)).not.toContain("ase_");
    expect(await list(viewer)).toEqual(before);
    expect((await call(dev, "GET", "/v1/agents", undefined, ws)).status).toBe(403);

    const path = `/v1/agents/${ws.agentId}/disconnect`;
    expect((await call(viewer, "POST", path, undefined, ws)).status).toBe(403);
    expect(
      (await call(ws.ownerId, "POST", `/v1/agents/${randomUUID()}/disconnect`, undefined, ws))
        .status,
    ).toBe(404);
    // Another workspace's agent is not this workspace's to disconnect.
    expect(
      (await call(ws.ownerId, "POST", `/v1/agents/${live.agentId}/disconnect`, undefined, ws))
        .status,
    ).toBe(404);

    const res = await call(ws.ownerId, "POST", path, undefined, ws);
    expect(res.status).toBe(200);
    expect(v1.agentItem.parse(await res.json())).toMatchObject({ id: ws.agentId, activeKeys: 0 });
    const left = await db.query<{ n: number }>(
      "select count(*)::int as n from api_keys where agent_id = $1 and revoked_at is null",
      [ws.agentId],
    );
    expect(left.rows[0]?.n).toBe(0);
    const again = await call(ws.ownerId, "POST", path, undefined, ws);
    expect(v1.agentItem.parse(await again.json()).activeKeys).toBe(0);
    expect((await list(ws.ownerId))[0]?.activeKeys).toBe(0);
  });
});
