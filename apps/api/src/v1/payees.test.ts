/**
 * ADR 0018, 4.5 against a real schema (PGlite, every migration): people list
 * payees, add one with the bank's name check, and change its bank details,
 * which starts the ladder's hold (ADR 0016 rule 13). Agent keys keep their
 * own GET /v1/payees and can't add or change payees (rule 41).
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
const HOUR = 3_600_000;

let db: PGlite;
let app: Hono;
let a: SeededWorkspace;
let b: SeededWorkspace;
let payer: string;
let viewer: string;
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

const listOf = async (user: string, ws: SeededWorkspace = a) => {
  const res = await call(user, "GET", "/v1/payees", undefined, ws);
  expect(res.status).toBe(200);
  return v1.payeesResponse.parse(await res.json()).items;
};

beforeAll(async () => {
  db = await freshDatabase();
  a = await seedWorkspace(db, "Kola Foods");
  b = await seedWorkspace(db, "Other Ltd");
  payer = await memberOfA("payer");
  viewer = await memberOfA("finance_viewer");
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

describe("GET /v1/payees for people", () => {
  it("lists the workspace's live bank payees, never the full number", async () => {
    const items = await listOf(a.ownerId);
    expect(items.map((p) => p.id)).toContain(a.payeeId);
    const seeded = items.find((p) => p.id === a.payeeId);
    expect(seeded).toMatchObject({
      name: "Rider: Emeka O.",
      bankCode: "058",
      verifiedName: "EMEKA OKONKWO",
      holdUntil: null,
      replaces: null,
    });
    // The seeded full number never comes back. (A uuid can hold ten digits
    // in a row, so look for the number itself.)
    const full = await db.query<{ account_number: string }>(
      "select account_number from payees where id = $1",
      [a.payeeId],
    );
    expect(JSON.stringify(items)).not.toContain(full.rows[0]?.account_number);
    expect(seeded).not.toHaveProperty("accountNumber");
    expect((await listOf(b.ownerId, b)).map((p) => p.id)).not.toContain(a.payeeId);
  });

  it("is for owners and payers only", async () => {
    expect((await listOf(payer)).length).toBeGreaterThan(0);
    for (const user of [a.approverId, viewer]) {
      const res = await call(user, "GET", "/v1/payees");
      expect(res.status).toBe(403);
    }
  });

  it("leaves the agent's own route to agent keys", async () => {
    const key = await keyWith(["payments:create"]);
    const res = await app.request("/v1/payees", { headers: { authorization: `Bearer ${key}` } });
    expect(res.status).toBe(200);
    const body = (await res.json()) as { payees: { id: string }[] };
    expect(body.payees.map((p) => p.id)).toContain(a.payeeId);

    const narrow = await keyWith(["receipts:read"]);
    const refused = await app.request("/v1/payees", {
      headers: { authorization: `Bearer ${narrow}` },
    });
    expect(refused.status).toBe(403);
  });

  it("answers 401 to no sign-in", async () => {
    const res = await app.request("/v1/payees");
    expect(res.status).toBe(401);
  });
});

describe("POST /v1/payees", () => {
  it("adds a payee with the bank's name and a cooling-off period", async () => {
    const res = await call(payer, "POST", "/v1/payees", {
      name: "  Bisi (cleaner) ",
      bankCode: "044",
      accountNumber: "2233445566",
    });
    expect(res.status).toBe(201);
    const p = v1.payeeItem.parse(await res.json());
    expect(p).toMatchObject({
      name: "Bisi (cleaner)",
      bankCode: "044",
      accountLast4: "5566",
      holdUntil: null,
      replaces: null,
    });
    expect(p.verifiedName.length).toBeGreaterThan(0);
    expect(Date.parse(p.activeFrom)).toBeGreaterThan(Date.now());
    const row = await db.query<{ account_number: string; added_by: string; status: string }>(
      "select account_number, added_by, status from payees where id = $1",
      [p.id],
    );
    expect(row.rows[0]).toEqual({
      account_number: "2233445566",
      added_by: payer,
      status: "cooling_off",
    });
  });

  it("refuses the same account twice, bad input, and people who don't manage payees", async () => {
    const body = { name: "Bisi again", bankCode: "044", accountNumber: "2233445566" };
    const dup = await call(a.ownerId, "POST", "/v1/payees", body);
    expect(dup.status).toBe(409);
    expect((await code(dup)).code).toBe("conflict");

    const bad = await call(a.ownerId, "POST", "/v1/payees", { ...body, accountNumber: "12" });
    expect(bad.status).toBe(400);
    const long = await call(a.ownerId, "POST", "/v1/payees", {
      ...body,
      name: "x".repeat(101),
      accountNumber: "3344556677",
    });
    expect(long.status).toBe(400);

    const approver = await call(a.approverId, "POST", "/v1/payees", {
      ...body,
      accountNumber: "3344556677",
    });
    expect(approver.status).toBe(403);
  });

  it("refuses agent keys, whatever their scopes", async () => {
    const key = await keyWith(["payments:create", "receipts:read"]);
    const res = await app.request("/v1/payees", {
      method: "POST",
      headers: { authorization: `Bearer ${key}`, "content-type": "application/json" },
      body: JSON.stringify({ name: "X", bankCode: "044", accountNumber: "4455667788" }),
    });
    expect(res.status).toBe(403);
  });
});

describe("PATCH /v1/payees/{id}", () => {
  it("replaces bank details, disables the old payee and starts the hold", async () => {
    const added = v1.payeeItem.parse(
      await (
        await call(a.ownerId, "POST", "/v1/payees", {
          name: "Diesel supplier",
          bankCode: "033",
          accountNumber: "5566778899",
        })
      ).json(),
    );
    const before = Date.now();
    const res = await call(payer, "PATCH", `/v1/payees/${added.id}`, {
      bankCode: "058",
      accountNumber: "6677889900",
    });
    expect(res.status).toBe(200);
    const changed = v1.payeeItem.parse(await res.json());
    expect(changed).toMatchObject({
      name: "Diesel supplier",
      bankCode: "058",
      accountLast4: "9900",
      replaces: added.id,
    });
    expect(changed.id).not.toBe(added.id);
    // The seeded ladder holds for 24 hours.
    const hold = Date.parse(changed.holdUntil ?? "");
    expect(hold).toBeGreaterThanOrEqual(before + 24 * HOUR - 5_000);
    expect(hold).toBeLessThanOrEqual(Date.now() + 24 * HOUR + 5_000);

    const ids = (await listOf(a.ownerId)).map((p) => p.id);
    expect(ids).toContain(changed.id);
    expect(ids).not.toContain(added.id);
    const change = await db.query<{ old_last4: string; new_last4: string; changed_by: string }>(
      "select old_last4, new_last4, changed_by from payee_detail_changes where new_payee_id = $1",
      [changed.id],
    );
    expect(change.rows[0]).toEqual({ old_last4: "8899", new_last4: "9900", changed_by: payer });

    // The old details were replaced, so they can't be changed again.
    const again = await call(a.ownerId, "PATCH", `/v1/payees/${added.id}`, {
      bankCode: "011",
      accountNumber: "7788990011",
    });
    expect(again.status).toBe(409);
  });

  it("refuses a name on its own, the same details, and an unknown payee", async () => {
    const nameOnly = await call(a.ownerId, "PATCH", `/v1/payees/${a.payeeId}`, { name: "Emeka" });
    expect(nameOnly.status).toBe(422);
    expect((await code(nameOnly)).details).toEqual({ field: "name" });

    const row = await db.query<{ account_number: string }>(
      "select account_number from payees where id = $1",
      [a.payeeId],
    );
    const same = await call(a.ownerId, "PATCH", `/v1/payees/${a.payeeId}`, {
      bankCode: "058",
      accountNumber: row.rows[0]!.account_number,
    });
    expect(same.status).toBe(422);

    const half = await call(a.ownerId, "PATCH", `/v1/payees/${a.payeeId}`, { bankCode: "058" });
    expect(half.status).toBe(400);

    const unknown = await call(a.ownerId, "PATCH", `/v1/payees/${randomUUID()}`, {
      bankCode: "058",
      accountNumber: "8899001122",
    });
    expect(unknown.status).toBe(404);
    const otherWorkspace = await call(
      b.ownerId,
      "PATCH",
      `/v1/payees/${a.payeeId}`,
      { bankCode: "044", accountNumber: "8899001122" },
      b,
    );
    expect(otherWorkspace.status).toBe(404);
  });
});
