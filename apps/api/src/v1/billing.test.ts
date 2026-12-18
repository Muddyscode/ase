/**
 * Plan and invoices (ADR 0018, 4.8; migration 0026): owners and finance
 * viewers see the plan for the workspace's audience and its monthly
 * invoices, never another workspace's. There is no pay endpoint (rule 38).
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
let b: SeededWorkspace;
let c: SeededWorkspace;
let payer: string;
let viewer: string;
let developer: string;
const invoiceIds: Record<string, string> = {};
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

/** A founder-plan invoice: ₦15,000 a month plus ₦50 for each settled payment. */
async function invoice(ws: SeededWorkspace, period: string, payments: number): Promise<string> {
  const fees = payments * 5000;
  const rows = await db.query<{ id: string }>(
    `insert into invoices (workspace_id, period, plan_audience, monthly_price_minor,
       per_payment_fee_minor, settled_payments, fees_minor, total_minor)
     values ($1, $2, 'founder', 1500000, 5000, $3, $4, $5) returning id`,
    [ws.workspaceId, period, payments, fees, 1_500_000 + fees],
  );
  return rows.rows[0]?.id as string;
}

const listOf = async (user: string, query = "") => {
  const res = await call(user, "GET", `/v1/invoices${query}`);
  expect(res.status).toBe(200);
  return v1.invoicesResponse.parse(await res.json());
};

beforeAll(async () => {
  db = await freshDatabase();
  a = await seedWorkspace(db, "Kola Foods");
  b = await seedWorkspace(db, "Other Ltd");
  c = await seedWorkspace(db, "Not Onboarded Yet");
  payer = await memberOfA("payer");
  viewer = await memberOfA("finance_viewer");
  developer = await memberOfA("developer");
  await db.query("update workspaces set audience = 'founder' where id = $1", [a.workspaceId]);
  await db.query("update workspaces set audience = 'business' where id = $1", [b.workspaceId]);
  for (const [period, n] of [
    ["2026-09-01", 3],
    ["2026-10-01", 0],
    ["2026-11-01", 12],
  ] as const) {
    invoiceIds[period] = await invoice(a, period, n);
  }
  await db.query("update invoices set status = 'issued' where id = $1", [invoiceIds["2026-11-01"]]);
  invoiceIds.other = await invoice(b, "2026-11-01", 1);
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

describe("GET /v1/plan", () => {
  it("answers the plan for this workspace's audience", async () => {
    for (const user of [a.ownerId, viewer]) {
      const res = await call(user, "GET", "/v1/plan");
      expect(res.status).toBe(200);
      expect(v1.planResponse.parse(await res.json())).toEqual({
        audience: "founder",
        monthlyPrice: { minor: "1500000", currency: "NGN" },
        perPaymentFee: { minor: "5000", currency: "NGN" },
      });
    }
  });

  it("says who the workspace is for must be chosen first", async () => {
    const res = await call(c.ownerId, "GET", "/v1/plan", undefined, c);
    expect(res.status).toBe(409);
    expect((await code(res)).code).toBe("conflict");
  });

  it("refuses approvers, payers, developers and agent keys", async () => {
    for (const user of [a.approverId, payer, developer]) {
      const res = await call(user, "GET", "/v1/plan");
      expect(res.status).toBe(403);
      expect((await code(res)).code).toBe("forbidden");
    }
    const key = await keyWith(["payments:create"]);
    const res = await app.request("/v1/plan", { headers: { authorization: `Bearer ${key}` } });
    expect(res.status).toBe(403);
  });
});

describe("GET /v1/invoices", () => {
  it("lists this workspace's invoices newest month first, a page at a time", async () => {
    const first = await listOf(viewer, "?limit=2");
    expect(first.items.map((i) => i.period)).toEqual(["2026-11-01", "2026-10-01"]);
    expect(first.next).toBe("2026-10-01");
    expect(first.items[0]).toEqual({
      id: invoiceIds["2026-11-01"],
      period: "2026-11-01",
      audience: "founder",
      monthlyPrice: { minor: "1500000", currency: "NGN" },
      perPaymentFee: { minor: "5000", currency: "NGN" },
      settledPayments: 12,
      fees: { minor: "60000", currency: "NGN" },
      total: { minor: "1560000", currency: "NGN" },
      status: "issued",
      issuedAt: expect.any(String) as string,
      paidAt: null,
    });
    const second = await listOf(a.ownerId, `?limit=2&before=${first.next ?? ""}`);
    expect(second.items.map((i) => i.period)).toEqual(["2026-09-01"]);
    expect(second.next).toBeNull();
  });

  it("never shows another workspace's invoices", async () => {
    const all = await listOf(a.ownerId);
    expect(all.items.map((i) => i.id)).not.toContain(invoiceIds.other);
    const empty = await call(c.ownerId, "GET", "/v1/invoices", undefined, c);
    expect(v1.invoicesResponse.parse(await empty.json())).toEqual({ items: [], next: null });
  });

  it("rejects a cursor that isn't the first of a month", async () => {
    const res = await call(a.ownerId, "GET", "/v1/invoices?before=2026-11-15");
    expect(res.status).toBe(400);
  });

  it("refuses payers", async () => {
    expect((await call(payer, "GET", "/v1/invoices")).status).toBe(403);
  });
});

describe("GET /v1/invoices/{id}", () => {
  it("answers one invoice with its payment count", async () => {
    const res = await call(viewer, "GET", `/v1/invoices/${invoiceIds["2026-09-01"] ?? ""}`);
    expect(res.status).toBe(200);
    const one = v1.invoiceItem.parse(await res.json());
    expect(one).toMatchObject({ period: "2026-09-01", settledPayments: 3, status: "draft" });
    expect(one.total).toEqual({ minor: "1515000", currency: "NGN" });
  });

  it("answers 404 for another workspace's invoice or a malformed id", async () => {
    for (const id of [invoiceIds.other ?? "", "nope"]) {
      const res = await call(a.ownerId, "GET", `/v1/invoices/${id}`);
      expect(res.status).toBe(404);
      expect((await code(res)).code).toBe("not_found");
    }
  });

  it("refuses a developer even for a real id", async () => {
    const res = await call(developer, "GET", `/v1/invoices/${invoiceIds["2026-09-01"] ?? ""}`);
    expect(res.status).toBe(403);
  });

  it("has no way to pay an invoice", async () => {
    const res = await call(a.ownerId, "POST", `/v1/invoices/${invoiceIds["2026-11-01"] ?? ""}/pay`);
    expect(res.status).toBe(404);
  });
});
