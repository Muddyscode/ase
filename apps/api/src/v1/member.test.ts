/**
 * /v1/member (ADR 0013): sign-in, the inbox, one intent's story, approve and
 * reject with idempotency, and what the agent then sees.
 */
import { createHash, randomUUID } from "node:crypto";
import { runWorker, type Clock } from "@ase/application";
import { supabaseTokenVerifier } from "@ase/adapters";
import {
  errorResponse,
  inboxResponse,
  intentDetailResponse,
  intentResponse,
  meResponse,
  memberDecisionResponse,
  verifyResponse,
} from "@ase/contracts";
import { freshDatabase, seedWorkspace, type SeededWorkspace } from "@ase/db/test-support";
import { instant } from "@ase/domain";
import type { PGlite } from "@electric-sql/pglite";
import type { Hono } from "hono";
import { SignJWT, createLocalJWKSet, exportJWK, generateKeyPair } from "jose";
import { beforeAll, describe, expect, it } from "vitest";
import { createApp } from "../create-app.js";
import { buildDeps, type ApiDeps } from "../deps.js";
import { fakeChecker } from "../test-support/fake-checker.js";
import { pgliteDatabase } from "../test-support/pglite-database.js";

const PROJECT = "https://abcdefghijklmnopqrst.supabase.co";
const clock: Clock = { now: () => instant(Date.now() + 2 * 86_400_000) };

let db: PGlite;
let app: Hono;
let deps: ApiDeps;
let a: SeededWorkspace;
let b: SeededWorkspace;
let sign: (sub: string) => Promise<string>;
let agentKey: string;

const ALNUM = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789";
const randomAlnum = (n: number) =>
  Array.from({ length: n }, () => ALNUM[Math.floor(Math.random() * ALNUM.length)]).join("");

/** An agent in workspace A with a USD mandate: above $100 a person decides. */
async function makeAgent(): Promise<string> {
  const twelve = randomAlnum(12);
  const key = `ase_sk_${twelve}_${randomAlnum(32)}`;
  const agentId = randomUUID();
  await db.transaction(async (tx) => {
    await tx.query(
      `insert into agents (id, workspace_id, name, api_key_hash, key_prefix, status)
       values ($1, $2, 'Infra agent', $3, $4, 'active')`,
      [agentId, a.workspaceId, createHash("sha256").update(key).digest("hex"), `ase_${twelve}`],
    );
    await tx.query(
      `insert into mandates (workspace_id, agent_id, version, purpose, currency, period,
         budget_minor, single_cap_minor, approval_threshold_minor, payee_rules,
         max_requests_per_hour, active_from)
       values ($1, $2, 1, 'Keep our infrastructure paid', 'USD', 'month', 100000, 20000,
         10000, '{"card": {"mode": "allow", "merchants": ["vercel.com"]}}',
         600, now() - interval '1 day')`,
      [a.workspaceId, agentId],
    );
  });
  return key;
}

/** A held intent: $150 is above the $100 approval threshold. */
async function held(minor = "15000"): Promise<string> {
  const res = await app.request("/v1/intents", {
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
      task: "Pay the Vercel invoice",
      reason: "Vercel hosts our product",
    }),
  });
  const body = intentResponse.parse(await res.json());
  expect(body.status).toBe("awaiting_approval");
  return body.id;
}

const as = async (user: string | null, path: string, init: RequestInit = {}) => {
  const headers = new Headers(init.headers);
  if (user !== null) headers.set("authorization", `Bearer ${await sign(user)}`);
  return app.request(`/v1/member${path}`, { ...init, headers });
};

const decide = (
  user: string,
  id: string,
  verb: "approve" | "reject",
  body: unknown,
  key: string | null = randomUUID(),
) =>
  as(user, `/intents/${id}/${verb}`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      ...(key === null ? {} : { "idempotency-key": key }),
    },
    body: JSON.stringify(body),
  });

const code = async (res: Response) => errorResponse.parse(await res.json()).error.code;

beforeAll(async () => {
  db = await freshDatabase({ nightPayments: true });
  a = await seedWorkspace(db, "Workspace A");
  b = await seedWorkspace(db, "Workspace B");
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
  deps = buildDeps(pgliteDatabase(db), { clock, checker: fakeChecker(), tokens });
  app = createApp(deps);
  agentKey = await makeAgent();
});

describe("sign-in", () => {
  it("refuses no token, a bad token, and an agent key", async () => {
    expect((await as(null, "/me")).status).toBe(401);
    const bad = await app.request("/v1/member/me", {
      headers: { authorization: "Bearer not.a.token" },
    });
    expect(bad.status).toBe(401);
    const agent = await app.request("/v1/member/me", {
      headers: { authorization: `Bearer ${agentKey}` },
    });
    expect(agent.status).toBe(401);
  });

  it("refuses a good token for someone in no workspace", async () => {
    const res = await as(randomUUID(), "/me");
    expect(res.status).toBe(403);
    expect(await code(res)).toBe("forbidden");
  });

  it("knows who you are, and is never cached", async () => {
    const res = await as(a.approverId, "/me");
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(meResponse.parse(await res.json())).toEqual({
      userId: a.approverId,
      workspaceId: a.workspaceId,
      role: "approver",
    });
  });
});

describe("the inbox", () => {
  it("lists held intents, newest first, in pages, with the agent's name", async () => {
    const ids = [await held(), await held(), await held()];
    const first = inboxResponse.parse(await (await as(a.ownerId, "/inbox?limit=2")).json());
    expect(first.items).toHaveLength(2);
    expect(first.items[0]?.agentName).toBe("Infra agent");
    expect(first.next).not.toBeNull();
    const rest = inboxResponse.parse(
      await (await as(a.ownerId, `/inbox?limit=50&after=${first.next ?? ""}`)).json(),
    );
    const seen = [...first.items, ...rest.items].map((i) => i.id);
    expect(new Set(seen).size).toBe(seen.length);
    for (const id of ids) expect(seen).toContain(id);
    expect(seen.indexOf(ids[2] as string)).toBeLessThan(seen.indexOf(ids[0] as string));
  });

  it("shows another workspace nothing", async () => {
    await held();
    const other = inboxResponse.parse(await (await as(b.ownerId, "/inbox")).json());
    expect(other.items).toEqual([]);
  });

  it("refuses a cursor that is not one", async () => {
    expect((await as(a.ownerId, "/inbox?after=1;drop")).status).toBe(400);
  });
});

describe("one intent's story", () => {
  it("shows the decision, the agent and the checks", async () => {
    const id = await held();
    const res = await as(a.ownerId, `/intents/${id}`);
    const detail = intentDetailResponse.parse(await res.json());
    expect(detail.intent.id).toBe(id);
    expect(detail.agentName).toBe("Infra agent");
    expect(detail.decisions[0]?.decidedBy).toBe("engine");
    expect(detail.decisions[0]?.outcome).toBe("review");
    expect(detail.cards).toEqual([]);
  });

  it("is a 404 from another workspace, as for one that does not exist", async () => {
    const id = await held();
    expect((await as(b.ownerId, `/intents/${id}`)).status).toBe(404);
    expect((await as(a.ownerId, `/intents/${randomUUID()}`)).status).toBe(404);
    expect((await as(a.ownerId, "/intents/not-a-uuid")).status).toBe(404);
  });
});

describe("approve", () => {
  it("approves once, queues the payment, and a retry with the key gets the same answer", async () => {
    const id = await held();
    const key = `approve-${randomUUID()}`;
    const first = await decide(a.approverId, id, "approve", { note: "Invoice checked" }, key);
    expect(first.status).toBe(200);
    expect(memberDecisionResponse.parse(await first.json())).toEqual({
      intentId: id,
      status: "approved",
    });
    const again = await decide(a.approverId, id, "approve", { note: "Invoice checked" }, key);
    expect(again.status).toBe(200);
    expect(again.headers.get("idempotent-replayed")).toBe("true");

    const jobs = await db.query<{ n: string }>(
      `select count(*)::text as n from outbox
       where kind = 'execute_intent' and payload ->> 'intent_id' = $1`,
      [id],
    );
    expect(jobs.rows[0]?.n).toBe("1");
    const decisions = await db.query<{ decided_by: string; reason: string | null }>(
      "select decided_by, reason from decisions where intent_id = $1 order by decided_at",
      [id],
    );
    expect(decisions.rows.at(-1)).toEqual({ decided_by: a.approverId, reason: "Invoice checked" });
  });

  it("a second approval with a new key changes nothing", async () => {
    const id = await held();
    expect((await decide(a.ownerId, id, "approve", {})).status).toBe(200);
    const second = await decide(a.approverId, id, "approve", {});
    expect(second.status).toBe(409);
    expect(await code(second)).toBe("conflict");
  });

  it("two people at once: exactly one approval", async () => {
    const id = await held();
    const results = await Promise.all([
      decide(a.ownerId, id, "approve", {}),
      decide(a.approverId, id, "approve", {}),
    ]);
    expect(results.map((r) => r.status).sort()).toEqual([200, 409]);
    const rows = await db.query<{ n: string }>(
      "select count(*)::text as n from decisions where intent_id = $1 and outcome = 'approve'",
      [id],
    );
    expect(rows.rows[0]?.n).toBe("1");
  });

  it("needs a key, and refuses a key reused for another request", async () => {
    const id = await held();
    const none = await decide(a.ownerId, id, "approve", {}, null);
    expect(await code(none)).toBe("idempotency_key_required");
    expect(await code(await decide(a.ownerId, id, "approve", {}, "short"))).toBe(
      "validation_failed",
    );
    const key = `k-${randomUUID()}`;
    await decide(a.ownerId, id, "approve", {}, key);
    const reused = await decide(a.ownerId, id, "reject", { reason: "No" }, key);
    expect(reused.status).toBe(422);
    expect(await code(reused)).toBe("idempotency_key_reused");
  });

  it("cannot reach another workspace's intent", async () => {
    const id = await held();
    const res = await decide(b.ownerId, id, "approve", {});
    expect(res.status).toBe(404);
    const status = await db.query<{ status: string }>(
      "select status from spend_intents where id = $1",
      [id],
    );
    expect(status.rows[0]?.status).toBe("awaiting_approval");
  });

  it("refuses when the mandate changed after the hold", async () => {
    const id = await held();
    await db.query(
      `insert into mandates (workspace_id, agent_id, version, purpose, currency, period,
         budget_minor, single_cap_minor, approval_threshold_minor, payee_rules,
         max_requests_per_hour, active_from)
       select workspace_id, agent_id, version + 1, purpose, currency, period, budget_minor,
         single_cap_minor, approval_threshold_minor, payee_rules, max_requests_per_hour,
         now() - interval '1 minute'
       from mandates m where m.id = (select mandate_id from spend_intents where id = $1)`,
      [id],
    );
    const res = await decide(a.ownerId, id, "approve", {});
    expect(res.status).toBe(422);
    const body = errorResponse.parse(await res.json());
    expect(body.error.code).toBe("decision_refused");
    expect(body.error.details).toMatchObject({ reason: "mandate_changed" });
    // A fresh agent for the remaining tests, on its own current mandate.
    agentKey = await makeAgent();
  });
});

describe("reject", () => {
  it("needs a reason", async () => {
    const id = await held();
    expect(await code(await decide(a.ownerId, id, "reject", {}))).toBe("validation_failed");
    expect(await code(await decide(a.ownerId, id, "reject", { reason: "   " }))).toBe(
      "validation_failed",
    );
  });

  it("rejects, and the agent reads the person's reason", async () => {
    const id = await held();
    const res = await decide(a.ownerId, id, "reject", { reason: "We moved off Vercel" });
    expect(res.status).toBe(200);
    expect(memberDecisionResponse.parse(await res.json()).status).toBe("rejected");

    const seen = await app.request(`/v1/intents/${id}`, {
      headers: { authorization: `Bearer ${agentKey}` },
    });
    const intent = intentResponse.parse(await seen.json());
    expect(intent.status).toBe("rejected");
    expect(intent.failure).toEqual({ code: "rejected_by_person", message: "We moved off Vercel" });

    const jobs = await db.query<{ n: string }>(
      `select count(*)::text as n from outbox where payload ->> 'intent_id' = $1
         and kind = 'execute_intent'`,
      [id],
    );
    expect(jobs.rows[0]?.n).toBe("0");
    expect((await decide(a.ownerId, id, "approve", {})).status).toBe(409);
  });
});

describe("receipts", () => {
  it("a rejected intent's receipt appears once the worker seals it", async () => {
    const id = await held();
    expect((await decide(a.ownerId, id, "reject", { reason: "Not now" })).status).toBe(200);
    expect((await as(a.ownerId, `/receipts/${id}`)).status).toBe(404);

    for (let i = 0; i < 20 && (await runWorker(deps.execution, 50)).length > 0; i++);

    const receipt = await as(a.ownerId, `/receipts/${id}`);
    expect(receipt.status).toBe(200);
    const body = (await receipt.json()) as {
      entries: { keyId: string }[];
      keys: { keyId: string }[];
    };
    expect(body.entries.length).toBeGreaterThan(0);
    expect(body.keys.map((k) => k.keyId)).toContain(body.entries[0]?.keyId);
    // Another workspace's person cannot read it.
    expect((await as(b.ownerId, `/receipts/${id}`)).status).toBe(404);
  });

  it("verify reports the first break in words", async () => {
    // The shared seed writes entry 1 with a stand-in signature (packages/db
    // test-support), so this workspace's chain is honestly broken there.
    const res = await as(a.ownerId, "/receipts/verify", { method: "POST" });
    expect(res.status).toBe(200);
    const body = verifyResponse.parse(await res.json());
    expect(body.ok).toBe(false);
    expect(body.entries).toBeNull();
    expect(body.problem).toMatch(/^unknown_key at entry 1: /);
  });
});

describe("held intents expire after 24 hours", () => {
  it("expires an old held intent, the agent is told why, and a person can no longer approve", async () => {
    const recent = await held();
    const rows = await db.query<{ id: string }>(
      `insert into spend_intents (workspace_id, agent_id, mandate_id, idempotency_key,
         request_hash, rail, amount_minor, currency, merchant, task, reason, status, created_at)
       select workspace_id, agent_id, mandate_id, $2, request_hash, rail, amount_minor, currency,
         merchant, task, reason, 'awaiting_approval', now() - interval '25 hours'
       from spend_intents where id = $1
       returning id`,
      [recent, `old-${randomUUID()}`],
    );
    const old = rows.rows[0]?.id as string;
    // The intent needs its engine decision, as every held intent has.
    await db.query(
      `insert into decisions (workspace_id, intent_id, outcome, checks, decided_by)
       select workspace_id, $1, outcome, checks, 'engine' from decisions where intent_id = $2`,
      [old, recent],
    );

    const report = await deps.member.expireHeld();
    expect(report.expired).toBeGreaterThanOrEqual(1);

    const status = await db.query<{ id: string; status: string }>(
      "select id, status from spend_intents where id = any($1::uuid[])",
      [[old, recent]],
    );
    const by = Object.fromEntries(status.rows.map((r) => [r.id, r.status]));
    expect(by[old]).toBe("expired");
    expect(by[recent]).toBe("awaiting_approval");

    const seen = await app.request(`/v1/intents/${old}`, {
      headers: { authorization: `Bearer ${agentKey}` },
    });
    expect(intentResponse.parse(await seen.json()).failure?.code).toBe("approval_expired");
    expect((await decide(a.ownerId, old, "approve", {})).status).toBe(409);
    // Running it again changes nothing.
    expect((await deps.member.expireHeld()).expired).toBe(0);
  });
});
