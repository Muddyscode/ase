/**
 * Notices for people (ADR 0018, 4.7; migrations 0025 and 0032): newest
 * first with the unread count, marking read, and the four switches. Each
 * person sees only their own.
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

async function notice(user: string, title: string, ws: SeededWorkspace = a): Promise<string> {
  // 0025 stamps the time itself. A short wait keeps two notices from
  // sharing a millisecond, which would leave their order to their ids.
  await new Promise((resolve) => setTimeout(resolve, 3));
  const rows = await db.query<{ id: string }>(
    `insert into notifications (workspace_id, user_id, kind, title, body)
     values ($1, $2, 'product_news', $3, 'Something new in the app.') returning id`,
    [ws.workspaceId, user, title],
  );
  return rows.rows[0]?.id as string;
}

const listOf = async (user: string, query = "") => {
  const res = await call(user, "GET", `/v1/notifications${query}`);
  expect(res.status).toBe(200);
  return v1.notificationsResponse.parse(await res.json());
};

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

describe("GET /v1/notifications", () => {
  it("lists a person's own notices, newest first, a page at a time, with the unread count", async () => {
    const reader = await memberOfA("developer");
    // People who chose product news get it; the default is off.
    await db.query(
      `insert into notification_preferences (workspace_id, user_id, product_news)
       values ($1, $2, true)`,
      [a.workspaceId, reader],
    );
    for (const t of ["First", "Second", "Third"]) await notice(reader, t);
    const first = await listOf(reader, "?limit=2");
    expect(first.items.map((n) => n.title)).toEqual(["Third", "Second"]);
    expect(first.unread).toBe(3);
    expect(first.items[0]).toMatchObject({ kind: "product_news", intentId: null, readAt: null });
    const second = await listOf(reader, `?limit=2&before=${first.next ?? ""}`);
    expect(second.items.map((n) => n.title)).toEqual(["First"]);
    expect(second.next).toBeNull();
    // Nobody else's notices.
    expect((await listOf(payer)).items).toHaveLength(0);
  });

  it("refuses a bad cursor, agent keys and no sign-in", async () => {
    const bad = await call(payer, "GET", "/v1/notifications?before=nope");
    expect(bad.status).toBe(400);
    expect((await code(bad)).code).toBe("validation_failed");
    const key = await keyWith(["payments:create"]);
    const keyed = await app.request("/v1/notifications", {
      headers: { authorization: `Bearer ${key}`, [v1.WORKSPACE_HEADER]: a.workspaceId },
    });
    expect(keyed.status).toBe(403);
    expect((await app.request("/v1/notifications")).status).toBe(401);
  });
});

describe("POST /v1/notifications/read", () => {
  it("marks some or all read, once, and never another person's", async () => {
    const me = await memberOfA("payer");
    const you = await memberOfA("payer");
    for (const who of [me, you]) {
      await db.query(
        `insert into notification_preferences (workspace_id, user_id, product_news)
         values ($1, $2, true)`,
        [a.workspaceId, who],
      );
    }
    const one = await notice(me, "One");
    await notice(me, "Two");
    const yours = await notice(you, "Yours");

    const some = await call(me, "POST", "/v1/notifications/read", { ids: [one, yours] });
    expect(some.status).toBe(200);
    expect(v1.markReadResponse.parse(await some.json())).toEqual({ marked: 1, unread: 1 });
    const again = await call(me, "POST", "/v1/notifications/read", { ids: [one] });
    expect(v1.markReadResponse.parse(await again.json())).toEqual({ marked: 0, unread: 1 });
    const all = await call(me, "POST", "/v1/notifications/read", { all: true });
    expect(v1.markReadResponse.parse(await all.json())).toEqual({ marked: 1, unread: 0 });

    expect((await listOf(me)).items.every((n) => n.readAt !== null)).toBe(true);
    expect((await listOf(you)).unread).toBe(1);
  });

  it("refuses an empty list and anything else as not matching the schema", async () => {
    for (const body of [{ ids: [] }, { all: false }, { ids: ["nope"] }, {}]) {
      expect((await call(payer, "POST", "/v1/notifications/read", body)).status).toBe(400);
    }
  });
});

describe("/v1/notification-preferences", () => {
  it("answers the defaults, then a person's own choices", async () => {
    const me = await memberOfA("finance_viewer");
    const read = async () => {
      const res = await call(me, "GET", "/v1/notification-preferences");
      expect(res.status).toBe(200);
      return v1.notificationPreferences.parse(await res.json());
    };
    expect(await read()).toEqual({
      approvalsWaiting: true,
      dailySummary: true,
      paymentProblems: true,
      productNews: false,
      repeatingPayments: true,
    });
    const next = {
      approvalsWaiting: false,
      dailySummary: true,
      paymentProblems: true,
      productNews: true,
      repeatingPayments: false,
    };
    const put = await call(me, "PUT", "/v1/notification-preferences", next);
    expect(put.status).toBe(200);
    expect(await read()).toEqual(next);
    expect(
      (await call(me, "PUT", "/v1/notification-preferences", { ...next, productNews: false }))
        .status,
    ).toBe(200);
    expect((await read()).productNews).toBe(false);
    // Each person's own: the payer still has the defaults.
    const theirs = await call(payer, "GET", "/v1/notification-preferences");
    expect(v1.notificationPreferences.parse(await theirs.json()).approvalsWaiting).toBe(true);
  });

  it("needs all four switches", async () => {
    const res = await call(payer, "PUT", "/v1/notification-preferences", { productNews: true });
    expect(res.status).toBe(400);
  });
});
