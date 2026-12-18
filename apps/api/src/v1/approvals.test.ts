/**
 * ADR 0018, 4.5 against a real schema (PGlite, every migration, as ase_app):
 * the approvals inbox and answers, with migration 0023's trigger checking
 * every answer again as it is written.
 */
import type { Clock } from "@ase/application";
import { supabaseTokenVerifier } from "@ase/adapters";
import { errorResponse, v1 } from "@ase/contracts";
import { freshDatabase, seedWorkspace, type SeededWorkspace } from "@ase/db/test-support";
import { instant } from "@ase/domain";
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
// The database stamps answers with its own clock, so the API uses the real one.
const clock: Clock = { now: () => instant(Date.now()) };

let db: PGlite;
let app: Hono;
let a: SeededWorkspace;
let bigApprover: string;
let mandateId: string;
let sign: (sub: string, signedInSecondsAgo?: number) => Promise<string>;

async function call(
  user: string,
  method: string,
  path: string,
  body?: unknown,
  opts: { signedInSecondsAgo?: number; key?: string } = {},
): Promise<Response> {
  const headers = new Headers({
    authorization: `Bearer ${await sign(user, opts.signedInSecondsAgo)}`,
  });
  headers.set(v1.WORKSPACE_HEADER, a.workspaceId);
  if (opts.key !== undefined) headers.set("idempotency-key", opts.key);
  if (body !== undefined) headers.set("content-type", "application/json");
  return app.request(path, {
    method,
    headers,
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
}

const code = async (res: Response) => errorResponse.parse(await res.json()).error;

async function memberOfA(role: string, limit: string | null = null): Promise<string> {
  const id = randomUUID();
  await db.query("insert into auth.users (id) values ($1)", [id]);
  await db.query(
    `insert into members (workspace_id, user_id, role, approval_limit_minor)
     values ($1, $2, $3, $4)`,
    [a.workspaceId, id, role, limit],
  );
  return id;
}

/**
 * A naira transfer the engine held for a person: the agent's, or one a
 * person prepared on the payments desk (migration 0028).
 */
async function held(amountMinor: bigint, preparedBy: string | null = null): Promise<string> {
  const id = randomUUID();
  const desk = (
    await db.query<{ agent: string; mandate: string }>(
      `select a.id as agent, m.id as mandate from agents a
       join mandates m on m.agent_id = a.id and m.currency = 'NGN'
       where a.workspace_id = $1 and a.is_desk`,
      [a.workspaceId],
    )
  ).rows[0];
  if (desk === undefined) throw new Error("no desk");
  await db.query(
    `insert into spend_intents (id, workspace_id, agent_id, mandate_id, idempotency_key,
       request_hash, rail, amount_minor, currency, payee_id, task, reason, prepared_by)
     values ($1, $2, $3, $4, $5, $6, 'transfer', $7, 'NGN', $8, 'Pay the supplier',
       'Invoice 77', $9)`,
    [
      id,
      a.workspaceId,
      preparedBy === null ? a.agentId : desk.agent,
      preparedBy === null ? mandateId : desk.mandate,
      `key-${id}`,
      "f".repeat(64),
      amountMinor.toString(),
      a.payeeId,
      preparedBy,
    ],
  );
  await db.query(
    `insert into decisions (workspace_id, intent_id, outcome, checks, decided_by)
     values ($1, $2, 'review', '[]', 'engine')`,
    [a.workspaceId, id],
  );
  for (const status of ["evaluating", "awaiting_approval"]) {
    await db.query("update spend_intents set status = $1 where id = $2", [status, id]);
  }
  return id;
}

const statusOf = async (id: string) =>
  (await db.query<{ status: string }>("select status from spend_intents where id = $1", [id]))
    .rows[0]?.status;
const answersOf = async (id: string) =>
  (
    await db.query<{ user_id: string; step: number; answer: string; reason: string | null }>(
      `select user_id::text, step, answer, reason from approvals
       where intent_id = $1 order by step`,
      [id],
    )
  ).rows;

beforeAll(async () => {
  db = await freshDatabase({ nightPayments: true });
  a = await seedWorkspace(db, "Kola Foods");
  bigApprover = await memberOfA("approver", "2000000000");
  // A newer naira mandate large enough for the ladder's two steps.
  mandateId = randomUUID();
  await db.query(
    `insert into mandates (id, workspace_id, agent_id, version, purpose, currency, period,
       budget_minor, single_cap_minor, approval_threshold_minor, payee_rules,
       max_requests_per_hour, active_from)
     values ($1, $2, $3, 3, 'Supplier payments', 'NGN', 'month', 10000000000, 2000000000,
       100000, '{"transfer": {"payeeIds": [], "tags": ["riders"]}}', 60, now())`,
    [mandateId, a.workspaceId, a.agentId],
  );
  const keys = await generateKeyPair("ES256", { extractable: true });
  const jwk = { ...(await exportJWK(keys.publicKey)), kid: "t1", alg: "ES256" };
  sign = (sub, signedInSecondsAgo) => {
    const nowS = Math.floor(Date.now() / 1000);
    const claims: Record<string, unknown> = { role: "authenticated" };
    if (signedInSecondsAgo !== undefined) {
      claims["amr"] = [{ method: "password", timestamp: nowS - signedInSecondsAgo }];
    }
    return new SignJWT(claims)
      .setProtectedHeader({ alg: "ES256", kid: "t1" })
      .setSubject(sub)
      .setIssuer(`${PROJECT}/auth/v1`)
      .setAudience("authenticated")
      .setIssuedAt(nowS - 3600)
      .setExpirationTime(nowS + 600)
      .sign(keys.privateKey);
  };
  const tokens = supabaseTokenVerifier({
    projectUrl: PROJECT,
    keys: createLocalJWKSet({ keys: [jwk] }),
  });
  app = createApp(buildDeps(pgliteDatabase(db), { clock, checker: fakeChecker(), tokens }));
});

describe("the approvals inbox", () => {
  it("shows each person what they can approve now, and nobody else has one", async () => {
    const small = await held(300_000n);
    const big = await held(900_000_000n);
    // Only an owner or payer prepares (0039); whoever prepared it can't answer it.
    const mine = await held(400_000n, a.ownerId);

    const ids = async (user: string) => {
      const res = await call(user, "GET", "/v1/approvals");
      expect(res.status).toBe(200);
      const items = v1.approvalsResponse.parse(await res.json()).items;
      return items.map((i) => i.intentId);
    };
    const owner = await ids(a.ownerId);
    expect(owner).toEqual(expect.arrayContaining([small, big]));
    expect(owner).not.toContain(mine);
    // The owner answers first above the ladder.
    const approver = await ids(a.approverId);
    expect(approver).toEqual(expect.arrayContaining([small, mine]));
    expect(approver).not.toContain(big);

    const res = await call(a.ownerId, "GET", "/v1/approvals");
    const item = v1.approvalsResponse.parse(await res.json()).items.find((i) => i.intentId === big);
    expect(item).toMatchObject({
      agentName: "Ops agent",
      step: 1,
      needsFreshSignIn: true,
      priceLocked: true,
      nairaValue: { minor: "900000000", currency: "NGN" },
      answers: [],
    });

    for (const role of ["payer", "developer", "finance_viewer"]) {
      const res = await call(await memberOfA(role), "GET", "/v1/approvals");
      expect(res.status).toBe(403);
    }
  });
});

describe("answering a payment", () => {
  it("declines without a reason, and the agent hears a person declined", async () => {
    const id = await held(300_000n);
    const res = await call(a.approverId, "POST", `/v1/approvals/${id}`, { answer: "decline" });
    expect(res.status).toBe(200);
    expect(v1.approvalAnswerResponse.parse(await res.json())).toEqual({
      intentId: id,
      status: "rejected",
      step: 1,
    });
    expect(await statusOf(id)).toBe("rejected");
    expect(await answersOf(id)).toEqual([
      { user_id: a.approverId, step: 1, answer: "decline", reason: null },
    ]);
    const again = await call(a.ownerId, "POST", `/v1/approvals/${id}`, { answer: "approve" });
    expect(again.status).toBe(409);
  });

  it("approves inside the ladder in one step", async () => {
    const id = await held(300_000n);
    const res = await call(a.approverId, "POST", `/v1/approvals/${id}`, { answer: "approve" });
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ status: "approved", step: 1 });
    expect(await statusOf(id)).toBe("approved");
  });

  it("above the ladder: the owner first, with a fresh sign-in, then a second person", async () => {
    const id = await held(900_000_000n);
    const path = `/v1/approvals/${id}`;
    const yes = { answer: "approve" };

    let res = await call(bigApprover, "POST", path, yes, { signedInSecondsAgo: 60 });
    expect(res.status).toBe(403);
    expect((await code(res)).details).toMatchObject({ reason: "owner_first" });

    res = await call(a.ownerId, "POST", path, yes);
    expect(res.status).toBe(401);
    expect((await code(res)).code).toBe("fresh_sign_in_required");
    res = await call(a.ownerId, "POST", path, yes, { signedInSecondsAgo: 20 * 60 });
    expect(res.status).toBe(401);

    res = await call(a.ownerId, "POST", path, yes, { signedInSecondsAgo: 60 });
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ status: "awaiting_approval", step: 1 });
    expect(await statusOf(id)).toBe("awaiting_approval");

    res = await call(a.ownerId, "POST", path, yes, { signedInSecondsAgo: 60 });
    expect(res.status).toBe(409);
    // ₦9,000,000 is above the seeded approver's ₦5,000,000 limit.
    res = await call(a.approverId, "POST", path, yes, { signedInSecondsAgo: 60 });
    expect(res.status).toBe(403);
    expect((await code(res)).details).toMatchObject({ reason: "above_limit" });

    res = await call(bigApprover, "POST", path, yes, { signedInSecondsAgo: 60 });
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ status: "approved", step: 2 });
    expect(await statusOf(id)).toBe("approved");
    expect((await answersOf(id)).map((r) => [r.user_id, r.step])).toEqual([
      [a.ownerId, 1],
      [bigApprover, 2],
    ]);
  });

  it("refuses the person who prepared it", async () => {
    const id = await held(300_000n, a.ownerId);
    const res = await call(a.ownerId, "POST", `/v1/approvals/${id}`, { answer: "approve" });
    expect(res.status).toBe(403);
    expect((await code(res)).details).toMatchObject({ reason: "prepared_it" });
    expect(await answersOf(id)).toEqual([]);
  });

  it("replays the first answer for the same Idempotency-Key", async () => {
    const id = await held(300_000n);
    const send = () =>
      call(a.ownerId, "POST", `/v1/approvals/${id}`, { answer: "approve" }, { key: "answer-0001" });
    const first = await send();
    expect(first.status).toBe(200);
    const second = await send();
    expect(second.status).toBe(200);
    expect(second.headers.get("idempotent-replayed")).toBe("true");
    expect(await answersOf(id)).toHaveLength(1);
  });

  it("checks the body and the id", async () => {
    const id = await held(300_000n);
    let res = await call(a.ownerId, "POST", `/v1/approvals/${id}`, { answer: "maybe" });
    expect(res.status).toBe(400);
    res = await call(a.ownerId, "POST", `/v1/approvals/${id}`, {
      answer: "decline",
      reason: "two\nlines",
    });
    expect(res.status).toBe(400);
    res = await call(a.ownerId, "POST", "/v1/approvals/not-a-uuid", { answer: "approve" });
    expect(res.status).toBe(404);
    res = await call(a.ownerId, "POST", `/v1/approvals/${randomUUID()}`, { answer: "approve" });
    expect(res.status).toBe(404);
  });

  it("the dashboard's older approve and reject routes follow the same rules", async () => {
    const mine = await held(300_000n, a.ownerId);
    let res = await call(
      a.ownerId,
      "POST",
      `/v1/member/intents/${mine}/approve`,
      {},
      { key: "legacy-0001" },
    );
    expect(res.status).toBe(403);

    const id = await held(300_000n);
    res = await call(
      a.approverId,
      "POST",
      `/v1/member/intents/${id}/reject`,
      { reason: "Wrong supplier" },
      { key: "legacy-0002" },
    );
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ intentId: id, status: "rejected" });
    expect(await answersOf(id)).toEqual([
      { user_id: a.approverId, step: 1, answer: "decline", reason: "Wrong supplier" },
    ]);
  });
});
