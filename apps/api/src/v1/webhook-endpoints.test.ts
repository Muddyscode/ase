/**
 * Webhooks to agents (Q2 a; migration 0036; unit 29) against a real
 * schema: adding addresses as a person and as a key, and the worker tick
 * sending a signed delivery when a payment moves.
 */
import type { AddressCheck, Clock, SendResult } from "@ase/application";
import { aesGcmSealer, supabaseTokenVerifier, systemTimer } from "@ase/adapters";
import { errorResponse, v1 } from "@ase/contracts";
import { freshDatabase, seedWorkspace, type SeededWorkspace } from "@ase/db/test-support";
import { instant } from "@ase/domain";
import { workerDeps } from "@ase/worker/wiring";
import type { PGlite } from "@electric-sql/pglite";
import type { Hono } from "hono";
import { SignJWT, createLocalJWKSet, exportJWK, generateKeyPair } from "jose";
import { createHash, createHmac, randomBytes, randomUUID } from "node:crypto";
import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createApp } from "../create-app.js";
import { buildDeps, type BuildOptions } from "../deps.js";
import { fakeChecker } from "../test-support/fake-checker.js";
import { pgliteDatabase } from "../test-support/pglite-database.js";

const PROJECT = "https://abcdefghijklmnopqrst.supabase.co";
const TICK = "t".repeat(40);
const clock: Clock = { now: () => instant(Date.now()) };

let db: PGlite;
let app: Hono;
let ws: SeededWorkspace;
let sandbox: SeededWorkspace;
let payer: string;
let developer: string;
let sandboxDeveloper: string;
let sign: (sub: string) => Promise<string>;
let options: BuildOptions;
let answers: SendResult[] = [];
const sent: { url: string; headers: Record<string, string>; body: string }[] = [];

async function call(
  bearer: string,
  method: string,
  path: string,
  body?: unknown,
  workspace: SeededWorkspace | null = ws,
  on: Hono = app,
): Promise<Response> {
  const headers: Record<string, string> = { authorization: `Bearer ${bearer}` };
  if (workspace !== null) headers[v1.WORKSPACE_HEADER] = workspace.workspaceId;
  if (body !== undefined) headers["content-type"] = "application/json";
  return on.request(path, {
    method,
    headers,
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
}

const as = async (user: string, method: string, path: string, body?: unknown, w = ws) =>
  call(await sign(user), method, path, body, w);

const message = async (res: Response) => errorResponse.parse(await res.json()).error.message;

async function join(workspace: SeededWorkspace, role: string): Promise<string> {
  const id = randomUUID();
  await db.query("insert into auth.users (id) values ($1)", [id]);
  await db.query("insert into members (workspace_id, user_id, role) values ($1, $2, $3)", [
    workspace.workspaceId,
    id,
    role,
  ]);
  return id;
}

async function agentKey(scopes: string[]): Promise<string> {
  const twelve = randomBytes(9).toString("hex").slice(0, 12);
  const key = `ase_sk_${twelve}_${randomBytes(16).toString("hex")}`;
  await db.query(
    `insert into api_keys (workspace_id, agent_id, key_prefix, key_hash, environment, scopes)
     values ($1, $2, $3, $4, 'live', $5)`,
    [
      ws.workspaceId,
      ws.agentId,
      `ase_${twelve}`,
      createHash("sha256").update(key).digest("hex"),
      scopes,
    ],
  );
  return key;
}

const HOOK = { url: "https://agent.example.com/hooks", events: ["intent.waiting"] };

async function added(user: string, body: unknown = HOOK, w = ws) {
  const res = await as(user, "POST", "/v1/webhook-endpoints", body, w);
  expect(res.status).toBe(201);
  return v1.createWebhookEndpointResponse.parse(await res.json());
}

async function waitingPayment(): Promise<string> {
  const id = randomUUID();
  await db.query(
    `insert into spend_intents (id, workspace_id, agent_id, mandate_id, idempotency_key,
       request_hash, rail, amount_minor, currency, payee_id, task, reason)
     values ($1, $2, $3, $4, $5, $6, 'transfer', 500000, 'NGN', $7, 'Pay supplier', 'Invoice')`,
    [id, ws.workspaceId, ws.agentId, ws.ngnMandateId, randomUUID(), "f".repeat(64), ws.payeeId],
  );
  for (const s of ["evaluating", "awaiting_approval"]) {
    await db.query("update spend_intents set status = $1 where id = $2", [s, id]);
  }
  return id;
}

const tick = () =>
  app.request("/internal/worker/tick", {
    method: "POST",
    headers: { authorization: `Bearer ${TICK}` },
  });

beforeAll(async () => {
  db = await freshDatabase();
  ws = await seedWorkspace(db, "Kola Foods");
  sandbox = await seedWorkspace(db, "Ada Sandbox");
  await db.query(
    "update workspaces set kind = 'sandbox', sandbox_status = 'active', daily_intent_limit = 50 where id = $1",
    [sandbox.workspaceId],
  );
  payer = await join(ws, "payer");
  developer = await join(ws, "developer");
  sandboxDeveloper = await join(sandbox, "developer");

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
  options = {
    clock,
    checker: fakeChecker(),
    tokens,
    execution: wired,
    receipts: wired.verify,
    webhooks: {
      guard: {
        check: (url: string): Promise<AddressCheck> =>
          Promise.resolve(url.includes("internal-ish") ? "not_public" : "ok"),
      },
      sealer: aesGcmSealer(randomBytes(32).toString("base64")),
      sender: {
        post: (url, headers, body) => {
          sent.push({ url, headers: { ...headers }, body });
          return Promise.resolve(answers.shift() ?? { kind: "answered", status: 200 });
        },
      },
    },
  };
  app = createApp(buildDeps(pg, options), TICK);
});

beforeEach(async () => {
  sent.length = 0;
  answers = [];
  await db.exec(`
    alter table webhook_deliveries disable trigger webhook_deliveries_delete_rule;
    alter table webhook_endpoints disable trigger webhook_endpoints_guard;
    delete from webhook_deliveries; delete from webhook_endpoints;
    alter table webhook_deliveries enable trigger webhook_deliveries_delete_rule;
    alter table webhook_endpoints enable trigger webhook_endpoints_guard;`);
});

describe("adding and listing webhook addresses", () => {
  it("shows an owner the secret once and keeps only a sealed copy", async () => {
    const out = await added(ws.ownerId);
    expect(out.secret).toMatch(/^whsec_/);
    expect(out.endpoint).toMatchObject({ url: HOOK.url, events: HOOK.events, disabledAt: null });
    const [row] = (
      await db.query<{ secret_sealed: string; created_by_user: string }>(
        "select secret_sealed, created_by_user from webhook_endpoints",
      )
    ).rows;
    expect(row!.secret_sealed).not.toContain(out.secret);
    expect(row!.created_by_user).toBe(ws.ownerId);
    const list = await as(ws.ownerId, "GET", "/v1/webhook-endpoints");
    expect(list.status).toBe(200);
    const body = v1.webhookEndpointsResponse.parse(await list.json());
    expect(body.items).toEqual([out.endpoint]);
    expect(JSON.stringify(body)).not.toContain("whsec_");
  });

  it("lets a developer manage them in a sandbox only, and never a payer", async () => {
    for (const user of [payer, developer]) {
      const res = await as(user, "POST", "/v1/webhook-endpoints", HOOK);
      expect(res.status).toBe(403);
      expect(await message(res)).toMatch(/owners manage webhooks/);
    }
    await added(sandboxDeveloper, HOOK, sandbox);
  });

  it("lets a key in only with webhooks:manage", async () => {
    const plain = await agentKey(["payments:create"]);
    const res = await call(plain, "POST", "/v1/webhook-endpoints", HOOK, null);
    expect(res.status).toBe(403);
    expect(await message(res)).toMatch(/webhooks:manage/);
    const manager = await agentKey(["webhooks:manage"]);
    const ok = await call(manager, "POST", "/v1/webhook-endpoints", HOOK, null);
    expect(ok.status).toBe(201);
    const { endpoint } = v1.createWebhookEndpointResponse.parse(await ok.json());
    const off = await call(
      manager,
      "POST",
      `/v1/webhook-endpoints/${endpoint.id}/disable`,
      undefined,
      null,
    );
    expect(off.status).toBe(200);
    expect(v1.webhookEndpoint.parse(await off.json()).disabledReason).toBe("by_key");
  });

  it("refuses plain http, a private address, and an event twice", async () => {
    const http = await as(ws.ownerId, "POST", "/v1/webhook-endpoints", {
      ...HOOK,
      url: "http://agent.example.com/hooks",
    });
    expect(http.status).toBe(400);
    const internal = await as(ws.ownerId, "POST", "/v1/webhook-endpoints", {
      ...HOOK,
      url: "https://internal-ish.example.com/hooks",
    });
    expect(internal.status).toBe(422);
    const twice = await as(ws.ownerId, "POST", "/v1/webhook-endpoints", {
      ...HOOK,
      events: ["intent.waiting", "intent.waiting"],
    });
    expect(twice.status).toBe(400);
  });

  it("holds a workspace to ten working addresses", async () => {
    for (let i = 0; i < 10; i += 1) await added(ws.ownerId);
    const res = await as(ws.ownerId, "POST", "/v1/webhook-endpoints", HOOK);
    expect(res.status).toBe(409);
  });

  it("answers 503 and saves nothing when no sealing key is set", async () => {
    const unsealed = createApp(
      buildDeps(pgliteDatabase(db), {
        ...options,
        webhooks: { ...options.webhooks, sealer: null },
      }),
    );
    const res = await call(
      await sign(ws.ownerId),
      "POST",
      "/v1/webhook-endpoints",
      HOOK,
      ws,
      unsealed,
    );
    expect(res.status).toBe(503);
    expect((await db.query("select 1 from webhook_endpoints")).rows).toEqual([]);
  });

  it("turns an address off once, and 404s for another workspace's", async () => {
    const { endpoint } = await added(ws.ownerId);
    const path = `/v1/webhook-endpoints/${endpoint.id}/disable`;
    const first = await as(ws.ownerId, "POST", path);
    const second = await as(ws.ownerId, "POST", path);
    expect(first.status).toBe(200);
    expect(await second.json()).toEqual(await first.json());
    const elsewhere = await as(sandboxDeveloper, "POST", path, undefined, sandbox);
    expect(elsewhere.status).toBe(404);
  });
});

describe("sending", () => {
  it("sends a signed delivery on the worker tick when a payment waits, then lists it", async () => {
    const { endpoint, secret } = await added(ws.ownerId);
    const intentId = await waitingPayment();
    const res = await tick();
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ webhooksDelivered: 1, webhooksFailed: 0 });

    expect(sent).toHaveLength(1);
    const [msg] = sent;
    const payload = v1.webhookPayload.parse(JSON.parse(msg!.body));
    expect(payload).toMatchObject({
      event: "intent.waiting",
      intentId,
      status: "awaiting_approval",
    });
    expect(msg!.headers["ase-delivery"]).toBe(payload.id);
    const [, t, v] = /^t=(\d+),v1=([0-9a-f]{64})$/.exec(msg!.headers["ase-signature"]!)!;
    expect(v).toBe(createHmac("sha256", secret).update(`${t}.${msg!.body}`).digest("hex"));

    const list = await as(ws.ownerId, "GET", `/v1/webhook-endpoints/${endpoint.id}/deliveries`);
    const page = v1.webhookDeliveriesResponse.parse(await list.json());
    expect(page.items).toHaveLength(1);
    expect(page.items[0]).toMatchObject({ state: "delivered", attempts: 1, lastStatus: 200 });
  });

  it("keeps a delivery the address refused, to try again a minute later", async () => {
    const { endpoint } = await added(ws.ownerId);
    await waitingPayment();
    answers = [{ kind: "answered", status: 500 }];
    expect(await (await tick()).json()).toMatchObject({ webhooksDelivered: 0, webhooksFailed: 1 });
    const list = await as(ws.ownerId, "GET", `/v1/webhook-endpoints/${endpoint.id}/deliveries`);
    const [item] = v1.webhookDeliveriesResponse.parse(await list.json()).items;
    expect(item).toMatchObject({ state: "pending", attempts: 1, lastStatus: 500 });
    const wait = Date.parse(item!.nextAttemptAt!) - Date.now();
    expect(wait).toBeGreaterThan(50_000);
    // Not due yet: the next tick sends nothing.
    await tick();
    expect(sent).toHaveLength(1);
  });

  it("pages deliveries with a cursor and refuses a bad one", async () => {
    const { endpoint } = await added(ws.ownerId);
    for (let i = 0; i < 3; i += 1) await waitingPayment();
    const path = `/v1/webhook-endpoints/${endpoint.id}/deliveries`;
    const first = v1.webhookDeliveriesResponse.parse(
      await (await as(ws.ownerId, "GET", `${path}?limit=2`)).json(),
    );
    expect(first.items).toHaveLength(2);
    expect(first.next).not.toBeNull();
    const rest = v1.webhookDeliveriesResponse.parse(
      await (await as(ws.ownerId, "GET", `${path}?limit=2&before=${first.next}`)).json(),
    );
    expect(rest.items).toHaveLength(1);
    expect(rest.next).toBeNull();
    expect((await as(ws.ownerId, "GET", `${path}?before=nope`)).status).toBe(400);
  });
});
