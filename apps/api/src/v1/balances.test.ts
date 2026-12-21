/**
 * Typed balances for runway (unit 45, migration 0041): the newest figure in
 * each currency, who typed it, and how long it lasts at the recent pace.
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
let a: SeededWorkspace;
let payer: string;
let sign: (sub: string) => Promise<string>;

async function call(
  user: string,
  method: string,
  path: string,
  body?: unknown,
  ws: SeededWorkspace = a,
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

async function memberOfA(role: string): Promise<string> {
  const id = randomUUID();
  await db.query("insert into auth.users (id) values ($1)", [id]);
  await db.query("insert into members (workspace_id, user_id, role) values ($1, $2, $3)", [
    a.workspaceId,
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

async function keyWith(scopes: readonly string[]): Promise<string> {
  const twelve = alnum(12);
  const key = `ase_sk_${twelve}_${alnum(32)}`;
  await db.query(
    `insert into api_keys (workspace_id, agent_id, key_prefix, key_hash, environment, scopes)
     values ($1, $2, $3, $4, 'sandbox', $5)`,
    [
      a.workspaceId,
      a.agentId,
      `ase_${twelve}`,
      createHash("sha256").update(key).digest("hex"),
      scopes,
    ],
  );
  return key;
}

beforeAll(async () => {
  db = await freshDatabase();
  a = await seedWorkspace(db, "Kola Foods");
  payer = await memberOfA("payer");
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
  );
});

const balances = async (user: string) => {
  const res = await call(user, "GET", "/v1/balances");
  expect(res.status).toBe(200);
  return v1.balancesResponse.parse(await res.json()).items;
};

describe("/v1/balances", () => {
  it("starts empty, and a typed balance comes back with who typed it and when", async () => {
    expect(await balances(a.ownerId)).toEqual([]);
    const res = await call(a.ownerId, "POST", "/v1/balances", {
      currency: "NGN",
      amountMinor: "15000000",
    });
    expect(res.status).toBe(201);
    const item = v1.balanceItem.parse(await res.json());
    expect(item.balance).toEqual({ minor: "15000000", currency: "NGN" });
    expect(item.typedBy.userId).toBe(a.ownerId);
    expect(item.stale).toBe(false);
    // Nothing settled yet: no pace, so no runway figure.
    expect(item.runway.months).toBeNull();
  });

  it("reads runway from what was paid at the recent pace", async () => {
    // The seeded transfer of 2,500.00 naira settles now, in a workspace a
    // day old: 75,000.00 a month, so 150,000.00 lasts 2 months.
    await db.query("update spend_intents set status = 'settled' where id = $1", [
      a.sendingIntentId,
    ]);
    const [ngn] = await balances(payer);
    expect(ngn?.runway).toEqual({
      monthly: { minor: "7500000", currency: "NGN" },
      basisDays: 1,
      months: 2,
    });
  });

  it("keeps the newest figure per currency, naira first", async () => {
    await call(payer, "POST", "/v1/balances", { currency: "USD", amountMinor: "0" });
    await new Promise((resolve) => setTimeout(resolve, 3));
    await call(a.approverId, "POST", "/v1/balances", { currency: "NGN", amountMinor: "3750000" });
    const items = await balances(a.ownerId);
    expect(items.map((i) => [i.balance.currency, i.balance.minor])).toEqual([
      ["NGN", "3750000"],
      ["USD", "0"],
    ]);
    expect(items[0]?.typedBy.userId).toBe(a.approverId);
    expect(items[0]?.runway.months).toBe(0.5);
    // No dollars were paid: no dollar runway.
    expect(items[1]?.runway.months).toBeNull();
  });

  it("refuses developers, agent keys and figures out of range", async () => {
    const dev = await memberOfA("developer");
    expect((await call(dev, "GET", "/v1/balances")).status).toBe(403);
    const typed = await call(dev, "POST", "/v1/balances", { currency: "NGN", amountMinor: "1" });
    expect(typed.status).toBe(403);
    expect((await code(typed)).code).toBe("forbidden");

    const key = await keyWith(["payments:create"]);
    const byKey = await app.request("/v1/balances", {
      headers: { authorization: `Bearer ${key}`, [v1.WORKSPACE_HEADER]: a.workspaceId },
    });
    expect(byKey.status).toBe(403);

    const huge = await call(a.ownerId, "POST", "/v1/balances", {
      currency: "NGN",
      amountMinor: "1000000000000001",
    });
    expect(huge.status).toBe(422);
    const bad = await call(a.ownerId, "POST", "/v1/balances", {
      currency: "EUR",
      amountMinor: "100",
    });
    expect(bad.status).toBe(400);
  });

  it("never shows one workspace's balance to another", async () => {
    const b = await seedWorkspace(db, "Other Co");
    expect(await balances(b.ownerId).catch(() => null)).toBeNull();
    const own = await call(b.ownerId, "GET", "/v1/balances", undefined, b);
    expect(v1.balancesResponse.parse(await own.json()).items).toEqual([]);
  });
});
