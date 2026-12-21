/**
 * Repeating payments against a real schema (PGlite, every migration):
 * an owner sets one up, which runs at once under the desk's ₦600,000 line
 * and waits for someone else above it; changes, a bill's amount for one
 * date, pause, resume and stop. Agent keys and developers stay out.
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
const DAY = 86_400_000;

let db: PGlite;
let app: Hono;
let a: SeededWorkspace;
let b: SeededWorkspace;
let payer: string;
let developer: string;
let billerId: string;
let sign: (sub: string) => Promise<string>;

/** A Lagos day `days` from today, as YYYY-MM-DD. */
const lagosDay = (days: number) =>
  new Date(Date.now() + 3_600_000 + days * DAY).toISOString().slice(0, 10);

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

const naira = (n: number) => ({ minor: String(n * 100), currency: "NGN" });

const rent = (amount = 150_000) => ({
  kind: "transfer",
  payeeId: a.payeeId,
  amount: naira(amount),
  every: "month",
  startsOn: lagosDay(10),
  ends: { kind: "never" },
});

async function setUp(terms: unknown, name = "Rent") {
  const res = await call(a.ownerId, "POST", "/v1/repeating-payments", { name, terms });
  expect(res.status).toBe(201);
  return v1.repeatingSavedResponse.parse(await res.json());
}

beforeAll(async () => {
  db = await freshDatabase();
  a = await seedWorkspace(db, "Adaeze Home");
  b = await seedWorkspace(db, "Other Ltd");
  payer = await memberOfA("payer");
  developer = await memberOfA("developer");
  billerId = randomUUID();
  await db.query(
    `insert into payees (id, workspace_id, kind, label, biller_id, customer_ref, added_by, active_from)
     values ($1, $2, 'biller', 'Electricity', 'ikedc', '45012345678', $3, now())`,
    [billerId, a.workspaceId, a.ownerId],
  );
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

describe("setting up", () => {
  it("runs at once when the owner's own line covers it", async () => {
    const { item, approved } = await setUp(rent());
    expect(approved).toBe(true);
    expect(item).toMatchObject({
      name: "Rent",
      status: "active",
      pauseReason: null,
      paidCount: 0,
      payee: { id: a.payeeId, kind: "bank_account" },
      pending: null,
      next: { dueOn: lagosDay(10), amount: naira(150_000), overCeiling: false },
    });
    expect(item.current).toMatchObject({ version: 1, state: "approved", upTo: null });
  });

  it("waits for someone else above ₦600,000, and they approve it", async () => {
    const { item, approved } = await setUp(rent(900_000), "Office rent");
    expect(approved).toBe(false);
    expect(item.status).toBe("awaiting_approval");
    expect(item.next).toBeNull();

    const self = await call(a.ownerId, "POST", `/v1/repeating-payments/${item.id}/answer`, {
      answer: "approve",
    });
    expect(self.status).toBe(403);
    expect((await code(self)).details).toMatchObject({ reason: "prepared_it" });

    const yes = await call(a.approverId, "POST", `/v1/repeating-payments/${item.id}/answer`, {
      answer: "approve",
    });
    expect(yes.status).toBe(200);
    const after = v1.repeatingItem.parse(await yes.json());
    expect(after.status).toBe("active");
    expect(after.current?.answers).toEqual([{ userId: a.approverId, step: 1, answer: "approve" }]);
  });

  it("a declined setup ends", async () => {
    const { item } = await setUp(rent(800_000), "Big one");
    const no = await call(a.approverId, "POST", `/v1/repeating-payments/${item.id}/answer`, {
      answer: "decline",
    });
    expect(v1.repeatingItem.parse(await no.json()).status).toBe("declined");
  });

  it("refuses terms the rules don't allow, naming the field", async () => {
    const past = await call(a.ownerId, "POST", "/v1/repeating-payments", {
      name: "Rent",
      terms: { ...rent(), startsOn: lagosDay(-3) },
    });
    expect(past.status).toBe(422);
    expect((await code(past)).details).toMatchObject({ field: "terms.startsOn" });

    const upToTransfer = await call(a.ownerId, "POST", "/v1/repeating-payments", {
      name: "Rent",
      terms: { ...rent(), upTo: naira(200_000) },
    });
    expect(upToTransfer.status).toBe(422);

    const wrongPayee = await call(a.ownerId, "POST", "/v1/repeating-payments", {
      name: "Rent",
      terms: { ...rent(), kind: "bill" },
    });
    expect(wrongPayee.status).toBe(422);
    expect((await code(wrongPayee)).message).toMatch(/bill to a biller/);

    const dollars = await call(a.ownerId, "POST", "/v1/repeating-payments", {
      name: "Rent",
      terms: { ...rent(), amount: { minor: "100", currency: "USD" } },
    });
    expect(dollars.status).toBe(400);
  });

  it("is for owners only; agent keys never start one", async () => {
    for (const user of [a.approverId, payer]) {
      const res = await call(user, "POST", "/v1/repeating-payments", { name: "x", terms: rent() });
      expect(res.status).toBe(403);
    }
    const twelve = randomBytes(9)
      .toString("base64url")
      .replace(/[^A-Za-z0-9]/g, "a")
      .slice(0, 12);
    const key = `ase_sk_${twelve}_${randomBytes(24).toString("hex").slice(0, 32)}`;
    await db.query(
      `insert into api_keys (workspace_id, agent_id, key_prefix, key_hash, environment, scopes)
       values ($1, $2, $3, $4, 'sandbox', $5)`,
      [
        a.workspaceId,
        a.agentId,
        `ase_${twelve}`,
        createHash("sha256").update(key).digest("hex"),
        ["payments:create"],
      ],
    );
    const res = await app.request("/v1/repeating-payments", {
      method: "POST",
      headers: { authorization: `Bearer ${key}`, "content-type": "application/json" },
      body: JSON.stringify({ name: "x", terms: rent() }),
    });
    expect(res.status).toBe(403);
  });
});

describe("reading", () => {
  it("everyone but developers sees them, one workspace at a time", async () => {
    const res = await call(payer, "GET", "/v1/repeating-payments");
    expect(res.status).toBe(200);
    const items = v1.repeatingResponse.parse(await res.json()).items;
    expect(items.length).toBeGreaterThanOrEqual(3);
    expect((await call(developer, "GET", "/v1/repeating-payments")).status).toBe(403);
    const other = await call(b.ownerId, "GET", "/v1/repeating-payments", undefined, b);
    expect(v1.repeatingResponse.parse(await other.json()).items).toEqual([]);
    const missing = await call(
      b.ownerId,
      "GET",
      `/v1/repeating-payments/${items[0]!.id}`,
      undefined,
      b,
    );
    expect(missing.status).toBe(404);
  });
});

describe("changing", () => {
  it("takes over at once under the line; a big change waits while the old terms run", async () => {
    const { item } = await setUp(rent());
    const small = await call(a.ownerId, "POST", `/v1/repeating-payments/${item.id}/terms`, {
      terms: rent(160_000),
    });
    expect(small.status).toBe(200);
    const changed = v1.repeatingSavedResponse.parse(await small.json());
    expect(changed.approved).toBe(true);
    expect(changed.item.current).toMatchObject({ version: 2, amount: naira(160_000) });

    const big = await call(a.ownerId, "POST", `/v1/repeating-payments/${item.id}/terms`, {
      terms: rent(700_000),
    });
    const waiting = v1.repeatingSavedResponse.parse(await big.json());
    expect(waiting.approved).toBe(false);
    expect(waiting.item.current?.amount).toEqual(naira(160_000));
    expect(waiting.item.pending).toMatchObject({ version: 3, amount: naira(700_000) });
    expect(waiting.item.status).toBe("active");

    const again = await call(a.ownerId, "POST", `/v1/repeating-payments/${item.id}/terms`, {
      terms: rent(170_000),
    });
    expect(again.status).toBe(409);

    const same = await call(a.approverId, "POST", `/v1/repeating-payments/${item.id}/answer`, {
      answer: "approve",
    });
    const done = v1.repeatingItem.parse(await same.json());
    expect(done.current).toMatchObject({ version: 3, amount: naira(700_000) });
    expect(done.pending).toBeNull();
  });
});

describe("a bill that varies", () => {
  it("takes an amount for one date, and above its 'up to' that date waits", async () => {
    const { item } = await setUp(
      {
        kind: "bill",
        payeeId: billerId,
        amount: naira(15_000),
        upTo: naira(20_000),
        every: "week",
        startsOn: lagosDay(2),
        ends: { kind: "after_count", count: 12 },
      },
      "Electricity",
    );
    expect(item.next).toMatchObject({ dueOn: lagosDay(2), amount: naira(15_000) });

    const wrongDay = await call(
      a.ownerId,
      "POST",
      `/v1/repeating-payments/${item.id}/date-amounts`,
      {
        dueOn: lagosDay(3),
        amount: naira(18_000),
      },
    );
    expect(wrongDay.status).toBe(422);

    const above = await call(
      a.approverId,
      "POST",
      `/v1/repeating-payments/${item.id}/date-amounts`,
      {
        dueOn: lagosDay(2),
        amount: naira(25_000),
      },
    );
    expect(above.status).toBe(200);
    const set = v1.repeatingDateAmountResponse.parse(await above.json());
    expect(set.overCeiling).toBe(true);
    expect(set.item.next).toMatchObject({ amount: naira(25_000), overCeiling: true });
    expect(set.item.dateAmounts).toEqual([
      { dueOn: lagosDay(2), amount: naira(25_000), setBy: a.approverId },
    ]);
    expect(set.item.current?.ends).toEqual({ kind: "after_count", count: 12 });
  });
});

describe("pause, resume and stop", () => {
  it("owners and approvers control it; payers can't; a stop is final", async () => {
    const { item } = await setUp(rent());
    const path = `/v1/repeating-payments/${item.id}`;
    expect((await call(payer, "POST", `${path}/pause`)).status).toBe(403);

    const paused = await call(a.approverId, "POST", `${path}/pause`);
    expect(v1.repeatingItem.parse(await paused.json())).toMatchObject({
      status: "paused",
      pauseReason: "person",
    });
    const twice = await call(a.ownerId, "POST", `${path}/pause`);
    expect(twice.status).toBe(409);

    const resumed = await call(a.ownerId, "POST", `${path}/resume`, {});
    expect(v1.repeatingItem.parse(await resumed.json()).status).toBe("active");

    const stopped = await call(a.ownerId, "POST", `${path}/stop`);
    const final = v1.repeatingItem.parse(await stopped.json());
    expect(final.status).toBe("stopped");
    expect(final.endedAt).not.toBeNull();
    expect(final.next).toBeNull();
    expect((await call(a.ownerId, "POST", `${path}/resume`, {})).status).toBe(409);
  });

  it("after a bank detail change, resuming needs the new details confirmed", async () => {
    const { item } = await setUp(rent());
    await db.query(
      "update repeating_payments set status = 'paused', pause_reason = 'bank_change' where id = $1",
      [item.id],
    );
    const path = `/v1/repeating-payments/${item.id}/resume`;
    const plain = await call(a.ownerId, "POST", path, {});
    expect(plain.status).toBe(422);
    expect((await code(plain)).details).toMatchObject({ reason: "confirm_bank_details" });
    const ok = await call(a.ownerId, "POST", path, { confirmBankDetails: true });
    expect(v1.repeatingItem.parse(await ok.json()).status).toBe("active");
  });
});
