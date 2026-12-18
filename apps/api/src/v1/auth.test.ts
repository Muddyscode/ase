/**
 * ADR 0018, section 8 step 2: key scopes, and the X-Workspace header for a
 * person in more than one workspace.
 */
import { createHash, randomUUID } from "node:crypto";
import type { Clock } from "@ase/application";
import { supabaseTokenVerifier } from "@ase/adapters";
import { errorResponse, meResponse, v1 } from "@ase/contracts";
import { freshDatabase, seedWorkspace, type SeededWorkspace } from "@ase/db/test-support";
import { instant } from "@ase/domain";
import type { PGlite } from "@electric-sql/pglite";
import type { Hono } from "hono";
import { SignJWT, createLocalJWKSet, exportJWK, generateKeyPair } from "jose";
import { beforeAll, describe, expect, it } from "vitest";
import { createApp } from "../create-app.js";
import { buildDeps } from "../deps.js";
import { fakeChecker } from "../test-support/fake-checker.js";
import { pgliteDatabase } from "../test-support/pglite-database.js";

const PROJECT = "https://abcdefghijklmnopqrst.supabase.co";
const clock: Clock = { now: () => instant(Date.now()) };
const ALNUM = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789";
const randomAlnum = (n: number) =>
  Array.from({ length: n }, () => ALNUM[Math.floor(Math.random() * ALNUM.length)]).join("");

let db: PGlite;
let app: Hono;
let a: SeededWorkspace;
let b: SeededWorkspace;
let sign: (sub: string) => Promise<string>;

/** A key for workspace A's agent that carries only the given scopes. */
async function keyWith(scopes: readonly string[]): Promise<string> {
  const twelve = randomAlnum(12);
  const key = `ase_sk_${twelve}_${randomAlnum(32)}`;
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

const code = async (res: Response) => errorResponse.parse(await res.json()).error.code;

const asPerson = async (user: string, workspace?: string) => {
  const headers = new Headers({ authorization: `Bearer ${await sign(user)}` });
  if (workspace !== undefined) headers.set(v1.WORKSPACE_HEADER, workspace);
  return app.request("/v1/member/me", { headers });
};

beforeAll(async () => {
  db = await freshDatabase({ nightPayments: true });
  a = await seedWorkspace(db, "Workspace A");
  b = await seedWorkspace(db, "Workspace B");
  // A's owner is also a payer in B.
  await db.query(`insert into members (workspace_id, user_id, role) values ($1, $2, 'payer')`, [
    b.workspaceId,
    a.ownerId,
  ]);
  const keys = await generateKeyPair("ES256", { extractable: true });
  const jwk = { ...(await exportJWK(keys.publicKey)), kid: "t1", alg: "ES256" };
  sign = (sub) =>
    new SignJWT({ role: "authenticated" })
      .setProtectedHeader({ alg: "ES256", kid: "t1" })
      .setSubject(sub)
      .setIssuer(`${PROJECT}/auth/v1`)
      .setAudience("authenticated")
      .setIssuedAt()
      .setExpirationTime("10m")
      .sign(keys.privateKey);
  const tokens = supabaseTokenVerifier({
    projectUrl: PROJECT,
    keys: createLocalJWKSet({ keys: [jwk] }),
  });
  app = createApp(buildDeps(pgliteDatabase(db), { clock, checker: fakeChecker(), tokens }));
});

describe("key scopes", () => {
  it("a key without payments:create cannot ask to pay", async () => {
    const key = await keyWith(["receipts:read"]);
    const res = await app.request("/v1/intents", {
      method: "POST",
      headers: {
        authorization: `Bearer ${key}`,
        "content-type": "application/json",
        "idempotency-key": randomUUID(),
      },
      body: JSON.stringify({
        rail: "card",
        amount: { minor: "500", currency: "USD" },
        merchant: "openai.com",
        task: "Top up",
        reason: "Credits",
      }),
    });
    expect(res.status).toBe(403);
    expect(await code(res)).toBe("forbidden");
  });

  it("a key without payments:create cannot read the budget or payees", async () => {
    const key = await keyWith(["receipts:read"]);
    for (const path of ["/v1/budget", "/v1/payees"]) {
      const res = await app.request(path, { headers: { authorization: `Bearer ${key}` } });
      expect(res.status).toBe(403);
    }
  });

  it("the budget names a currency when the agent has a rule set in each", async () => {
    const key = await keyWith(["payments:create"]);
    const get = (q: string) =>
      app.request(`/v1/budget${q}`, { headers: { authorization: `Bearer ${key}` } });
    const unsaid = await get("");
    expect(unsaid.status).toBe(400);
    const body = errorResponse.parse(await unsaid.json());
    expect(body.error.code).toBe("validation_failed");
    expect(body.error.details).toEqual({ field: "currency", currencies: ["NGN", "USD"] });
    for (const currency of ["NGN", "USD"]) {
      const res = await get(`?currency=${currency}`);
      expect(res.status).toBe(200);
      const json = (await res.json()) as { budget: { currency: string } };
      expect(json.budget.currency).toBe(currency);
    }
    expect((await get("?currency=EUR")).status).toBe(400);
  });

  it("a key without receipts:read cannot read a receipt; one with it gets past the check", async () => {
    const id = randomUUID();
    const payOnly = await keyWith(["payments:create"]);
    const denied = await app.request(`/v1/receipts/${id}`, {
      headers: { authorization: `Bearer ${payOnly}` },
    });
    expect(denied.status).toBe(403);
    const readOnly = await keyWith(["receipts:read"]);
    const allowed = await app.request(`/v1/receipts/${id}`, {
      headers: { authorization: `Bearer ${readOnly}` },
    });
    expect(allowed.status).not.toBe(403);
    expect(allowed.status).not.toBe(401);
  });

  it("a revoked key is refused like an unknown one", async () => {
    const key = await keyWith(["payments:create", "receipts:read"]);
    await db.query("update api_keys set revoked_at = now() where key_prefix = $1", [
      `ase_${key.slice(7, 19)}`,
    ]);
    const res = await app.request("/v1/budget", { headers: { authorization: `Bearer ${key}` } });
    expect(res.status).toBe(401);
  });
});

describe("the X-Workspace header", () => {
  it("someone in one workspace needs no header", async () => {
    const res = await asPerson(a.approverId);
    expect(res.status).toBe(200);
    expect(meResponse.parse(await res.json()).workspaceId).toBe(a.workspaceId);
  });

  it("someone in two workspaces must name one", async () => {
    const res = await asPerson(a.ownerId);
    expect(res.status).toBe(400);
    expect(await code(res)).toBe("validation_failed");
  });

  it("names the workspace, and the role is the one held there", async () => {
    const inA = meResponse.parse(await (await asPerson(a.ownerId, a.workspaceId)).json());
    expect(inA).toMatchObject({ workspaceId: a.workspaceId, role: "owner" });
    const inB = meResponse.parse(
      await (await asPerson(a.ownerId, b.workspaceId.toUpperCase())).json(),
    );
    expect(inB).toMatchObject({ workspaceId: b.workspaceId, role: "payer" });
  });

  it("refuses a workspace the person is not in, and a header that is not an id", async () => {
    const other = await asPerson(a.approverId, b.workspaceId);
    expect(other.status).toBe(403);
    expect(await code(other)).toBe("forbidden");
    const junk = await asPerson(a.approverId, "workspace-a");
    expect(junk.status).toBe(400);
    expect(await code(junk)).toBe("validation_failed");
  });
});
