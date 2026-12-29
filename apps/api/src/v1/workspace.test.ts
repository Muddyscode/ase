/**
 * ADR 0018, 4.2 against a real schema (PGlite, every migration, as ase_app):
 * who you are, the workspace, onboarding, pausing, and the activity log.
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
// Wednesday 2 December 2026, 12:00 in Lagos.
let now = Date.UTC(2026, 11, 2, 11, 0);
const clock: Clock = { now: () => instant(now) };

let db: PGlite;
let app: Hono;
let a: SeededWorkspace;
let b: SeededWorkspace;
let sign: (sub: string) => Promise<string>;

async function call(
  user: string,
  method: string,
  path: string,
  body?: unknown,
  workspace?: string,
): Promise<Response> {
  const headers = new Headers({ authorization: `Bearer ${await sign(user)}` });
  if (workspace !== undefined) headers.set(v1.WORKSPACE_HEADER, workspace);
  if (body !== undefined) headers.set("content-type", "application/json");
  return app.request(path, {
    method,
    headers,
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
}

const code = async (res: Response) => errorResponse.parse(await res.json()).error.code;

/** A new member of workspace A with the given role. */
async function memberOfA(role: "payer" | "finance_viewer" | "developer"): Promise<string> {
  const id = randomUUID();
  await db.query("insert into auth.users (id) values ($1)", [id]);
  await db.query("insert into members (workspace_id, user_id, role) values ($1, $2, $3)", [
    a.workspaceId,
    id,
    role,
  ]);
  return id;
}

beforeAll(async () => {
  db = await freshDatabase();
  a = await seedWorkspace(db, "Kola Foods");
  b = await seedWorkspace(db, "Workspace B");
  await db.query(
    `update auth.users set email = 'kola@example.com',
       raw_user_meta_data = '{"full_name": "Kola Adeyemi"}' where id = $1`,
    [a.ownerId],
  );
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

describe("GET /v1/me", () => {
  it("answers every workspace, with the role and limit in each, and needs no header", async () => {
    const res = await call(a.ownerId, "GET", "/v1/me");
    expect(res.status).toBe(200);
    const me = v1.meV1Response.parse(await res.json());
    expect(me.email).toBe("kola@example.com");
    expect(me.workspaces).toHaveLength(2);
    expect(me.workspaces.find((w) => w.workspaceId === a.workspaceId)).toMatchObject({
      workspaceName: "Kola Foods",
      role: "owner",
      approvalLimit: null,
    });
    const approver = v1.meV1Response.parse(
      await (await call(a.approverId, "GET", "/v1/me")).json(),
    );
    expect(approver.workspaces[0]?.approvalLimit).toEqual({ minor: "500000000", currency: "NGN" });
  });

  it("answers a signed-in person who is in no workspace, and refuses no sign-in", async () => {
    const stranger = randomUUID();
    await db.query("insert into auth.users (id) values ($1)", [stranger]);
    const me = v1.meV1Response.parse(await (await call(stranger, "GET", "/v1/me")).json());
    expect(me.workspaces).toEqual([]);
    expect((await app.request("/v1/me")).status).toBe(401);
  });
});

describe("GET and PATCH /v1/workspace", () => {
  it("any member reads it", async () => {
    const dev = await memberOfA("developer");
    const res = await call(dev, "GET", "/v1/workspace");
    expect(res.status).toBe(200);
    const w = v1.workspaceResponse.parse(await res.json());
    expect(w).toMatchObject({
      id: a.workspaceId,
      name: "Kola Foods",
      mode: "live",
      audienceChangeable: true,
      pause: { paused: false, until: null, since: null },
    });
  });

  it("an owner renames it, and the log says who", async () => {
    const res = await call(
      a.ownerId,
      "PATCH",
      "/v1/workspace",
      { name: " Kola Foods Ltd " },
      a.workspaceId,
    );
    expect(res.status).toBe(200);
    expect(v1.workspaceResponse.parse(await res.json()).name).toBe("Kola Foods Ltd");
    const log = await db.query<{ actor_id: string; details: { to: string } }>(
      "select actor_id, details from workspace_events where workspace_id = $1 and action = 'rename_workspace'",
      [a.workspaceId],
    );
    expect(log.rows[0]).toMatchObject({ actor_id: a.ownerId, details: { to: "Kola Foods Ltd" } });
  });

  it("only an owner may change it, and a bad body is refused", async () => {
    const res = await call(a.approverId, "PATCH", "/v1/workspace", { name: "Mine" });
    expect(res.status).toBe(403);
    expect(await code(res)).toBe("forbidden");
    const empty = await call(a.ownerId, "PATCH", "/v1/workspace", {}, a.workspaceId);
    expect(empty.status).toBe(400);
    const extra = await call(
      a.ownerId,
      "PATCH",
      "/v1/workspace",
      { name: "X", plan: "free" },
      a.workspaceId,
    );
    expect(extra.status).toBe(400);
  });
});

describe("POST /v1/workspace/sandbox/refill", () => {
  const REFILL = "/v1/workspace/sandbox/refill";

  it("refuses a live workspace", async () => {
    const live = await seedWorkspace(db, "Live one");
    const res = await call(live.ownerId, "POST", REFILL);
    expect([res.status, await code(res)]).toEqual([409, "conflict"]);
  });

  it("fills a sandbox once, however often it is pressed", async () => {
    const s = await seedWorkspace(db, "Sandbox one");
    await db.query(
      "update workspaces set kind = 'sandbox', sandbox_status = 'active', daily_intent_limit = 50 where id = $1",
      [s.workspaceId],
    );
    const wallet = async () =>
      (
        await db.query<{ total: string }>(
          `select coalesce(sum(e.amount_minor), 0)::text as total from ledger_entries e
           join ledger_accounts a on a.id = e.account_id
           where a.workspace_id = $1 and a.kind = 'wallet' and a.currency = 'NGN'`,
          [s.workspaceId],
        )
      ).rows[0]?.total;
    const before = BigInt((await wallet()) ?? "0");
    const first = v1.refillSandboxResponse.parse(
      await (await call(s.ownerId, "POST", REFILL)).json(),
    );
    const second = v1.refillSandboxResponse.parse(
      await (await call(s.ownerId, "POST", REFILL)).json(),
    );
    const want = before > 200_000_000n ? before : 200_000_000n;
    expect(first.added?.minor).toBe((want - before).toString());
    expect(second.added).toBeNull();
    expect(await wallet()).toBe(want.toString());
    expect((await call(s.approverId, "POST", REFILL)).status).toBe(403);
  });
});

describe("POST /v1/workspace/onboarding", () => {
  it("sets who the workspace is for and the answers, once", async () => {
    const body = { audience: "founder", answers: { team: "2-10", pays_in: ["NGN", "USD"] } };
    const res = await call(b.ownerId, "POST", "/v1/workspace/onboarding", body);
    expect(res.status).toBe(200);
    const w = v1.workspaceResponse.parse(await res.json());
    expect(w.audience).toBe("founder");
    expect(w.onboardedAt).toBe(new Date(now).toISOString());
    const again = await call(b.ownerId, "POST", "/v1/workspace/onboarding", body);
    expect(again.status).toBe(409);
    const stored = await db.query<{ onboarding: unknown }>(
      "select onboarding from workspaces where id = $1",
      [b.workspaceId],
    );
    expect(stored.rows[0]?.onboarding).toEqual(body.answers);
  });

  it("makes the limits typed the agent's rules, for naira and dollars", async () => {
    const d = await seedWorkspace(db, "limits");
    const res = await call(d.ownerId, "POST", "/v1/workspace/onboarding", {
      audience: "business",
      answers: {
        categories: ["suppliers", "utilities"],
        powerMode: "ask_every_time",
        perPaymentCap: "2500000",
        dailyCap: "10000000",
        quietHours: "22:00 to 07:00",
        twoPeopleAbove: "2000000",
      },
    });
    expect(res.status).toBe(200);
    expect(v1.onboardingResponse.parse(await res.json()).limitsApplied).toBe(true);
    const rules = await db.query<Record<string, unknown>>(
      `select distinct on (currency) currency, purpose, period, budget_minor::text as budget,
         single_cap_minor::text as cap, approval_threshold_minor::text as threshold,
         payee_rules, time_window, allow_night
       from mandates where agent_id = $1 order by currency, version desc`,
      [d.agentId],
    );
    const open = { days: [1, 2, 3, 4, 5, 6, 7], startMinute: 420, endMinute: 1320 };
    expect(rules.rows).toMatchObject([
      {
        currency: "NGN",
        purpose: "Pay for suppliers, utilities",
        period: "day",
        budget: "10000000",
        cap: "2500000",
        threshold: "0",
        time_window: open,
        allow_night: true,
      },
      { currency: "USD", threshold: "0", time_window: open },
    ]);
    const ladder = await db.query<{ max: string; version: number }>(
      `select single_approver_max_minor::text as max, version from approval_ladders
       where workspace_id = $1 order by version desc limit 1`,
      [d.workspaceId],
    );
    expect(ladder.rows).toEqual([{ max: "2000000", version: 2 }]);
  });

  it("lets a sandbox agent pay any payee people save, once it had only dollar rules", async () => {
    const d = await seedWorkspace(db, "sandbox-like");
    const agentId = randomUUID();
    await db.query(
      `insert into agents (id, workspace_id, name, api_key_hash, key_prefix, created_at)
       values ($1, $2, 'Sandbox agent', $3, 'ase_setupagent01', now() - interval '1 year')`,
      [agentId, d.workspaceId, "e".repeat(64)],
    );
    const res = await call(d.ownerId, "POST", "/v1/workspace/onboarding", {
      audience: "household",
      answers: { powerMode: "within_limits", perPaymentCap: "500000", weeklyCap: "2000000" },
    });
    expect(res.status).toBe(200);
    const rule = await db.query<{ payee_rules: unknown; period: string }>(
      "select payee_rules, period from mandates where agent_id = $1",
      [agentId],
    );
    expect(rule.rows).toEqual([
      {
        period: "week",
        payee_rules: {
          transfer: { payeeIds: [], tags: [], everySaved: true },
          bill: { payeeIds: [], tags: [], everySaved: true },
        },
      },
    ]);
  });

  it("refuses a limit it can't read, and saves nothing", async () => {
    const d = await seedWorkspace(db, "bad-limit");
    const res = await call(d.ownerId, "POST", "/v1/workspace/onboarding", {
      audience: "founder",
      answers: { perPaymentCap: "500000", dailyCap: "1000000", quietHours: "late" },
    });
    expect(res.status).toBe(400);
    const me = await call(d.ownerId, "GET", "/v1/workspace");
    expect(v1.workspaceResponse.parse(await me.json()).onboardedAt).toBeNull();
  });
});

describe("pause and resume", () => {
  it("an owner pauses until 08:00 tomorrow, everyone sees it, and resumes", async () => {
    const paused = await call(
      a.ownerId,
      "POST",
      "/v1/workspace/pause",
      { for: "until_morning" },
      a.workspaceId,
    );
    expect(paused.status).toBe(200);
    expect(await paused.json()).toEqual({
      paused: true,
      until: "2026-12-03T07:00:00.000Z",
      since: new Date(now).toISOString(),
    });
    const seen = v1.workspaceResponse.parse(
      await (await call(a.approverId, "GET", "/v1/workspace")).json(),
    );
    expect(seen.pause.paused).toBe(true);
    now += 60_000;
    const resumed = await call(a.ownerId, "POST", "/v1/workspace/resume", undefined, a.workspaceId);
    expect(resumed.status).toBe(200);
    expect(await resumed.json()).toEqual({ paused: false, until: null, since: null });
    const again = await call(a.ownerId, "POST", "/v1/workspace/resume", undefined, a.workspaceId);
    expect(again.status).toBe(409);
  });

  it("only an owner may pause, and only for the three choices", async () => {
    expect((await call(a.approverId, "POST", "/v1/workspace/pause", { for: "1h" })).status).toBe(
      403,
    );
    expect(
      (await call(a.ownerId, "POST", "/v1/workspace/pause", { for: "2h" }, a.workspaceId)).status,
    ).toBe(400);
  });
});

describe("GET /v1/activity", () => {
  it("owners and finance viewers read it newest first, with names and plain words", async () => {
    const res = await call(a.ownerId, "GET", "/v1/activity?limit=2", undefined, a.workspaceId);
    expect(res.status).toBe(200);
    const page = v1.activityResponse.parse(await res.json());
    expect(page.items).toHaveLength(2);
    expect(page.items[0]).toMatchObject({
      actor: "person",
      actorName: "Kola Adeyemi",
      kind: "resume",
      summary: "Resumed the agent",
    });
    expect(page.items[1]?.kind).toBe("pause");
    expect(page.next).toBe(page.items[1]?.seq);
    const viewer = await memberOfA("finance_viewer");
    const next = v1.activityResponse.parse(
      await (await call(viewer, "GET", `/v1/activity?before=${page.next}&limit=50`)).json(),
    );
    expect(next.items.every((i) => BigInt(i.seq) < BigInt(page.next ?? "0"))).toBe(true);
    expect(next.items.map((i) => i.kind)).toContain("rename_workspace");
  });

  it("other roles may not, and the cursor must be a seq", async () => {
    const payer = await memberOfA("payer");
    expect((await call(payer, "GET", "/v1/activity")).status).toBe(403);
    expect(
      (await call(a.ownerId, "GET", "/v1/activity?before=abc", undefined, a.workspaceId)).status,
    ).toBe(400);
  });

  it("is logged in the request log as a person", async () => {
    const rows = await db.query<{ caller: string; status: number }>(
      "select caller, status from api_requests where path = '/v1/activity' order by id",
    );
    expect(rows.rows.map((r) => r.caller)).toContain("person");
  });
});
