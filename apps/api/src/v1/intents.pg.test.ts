/**
 * Races on a real Postgres server (ADR 0006, section 4). PGlite has one
 * connection, so it can only ever run requests one at a time; this file
 * runs them truly at once, from several API instances with a connection
 * each, the way serverless instances would.
 *
 * Skipped unless both URLs are set. CI sets them against its throwaway
 * Postgres container. Never point them at ase-dev or production: the test
 * inserts rows as the owner.
 *   TEST_PG_OWNER_URL  a superuser or owner connection, to seed rows
 *   TEST_PG_APP_URL    the same database as ase_app (no BYPASSRLS)
 */
import { createHash, randomUUID } from "node:crypto";
import { mockFxProvider, postgresDatabase, postgresIntentStore, systemTimer } from "@ase/adapters";
import { relockFxQuote, type FxStore } from "@ase/application";
import { IntentId, WorkspaceId, instant } from "@ase/domain";
import { intentResponse } from "@ase/contracts";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createApp } from "../create-app.js";
import { buildDeps } from "../deps.js";
import { fakeChecker } from "../test-support/fake-checker.js";

const OWNER_URL = process.env["TEST_PG_OWNER_URL"];
const APP_URL = process.env["TEST_PG_APP_URL"];
const INSTANCES = 10;

describe.skipIf(OWNER_URL === undefined || APP_URL === undefined)("on real Postgres", () => {
  const owner = postgresDatabase(OWNER_URL ?? "");
  const pools = Array.from({ length: INSTANCES }, () => postgresDatabase(APP_URL ?? ""));
  // CI never calls Claude: a fake that answers consistent, and can be held open.
  const checker = fakeChecker();
  const apps = pools.map((db) => createApp(buildDeps(db, { checker })));
  const workspaceId = randomUUID();

  beforeAll(async () => {
    await owner.query("insert into workspaces (id, name) values ($1, 'Race test')", [workspaceId]);
  });

  afterAll(async () => {
    await Promise.all([owner.end(), ...pools.map((p) => p.end())]);
  });

  async function makeAgent(ws = workspaceId): Promise<{ key: string; agentId: string }> {
    const twelve = randomUUID().replaceAll("-", "").slice(0, 12);
    const key = `ase_sk_${twelve}_${randomUUID().replaceAll("-", "")}`;
    const agentId = randomUUID();
    await owner.transaction(async (tx) => {
      await tx.query(
        `insert into agents (id, workspace_id, name, api_key_hash, key_prefix)
         values ($1, $2, 'Race agent', $3, $4)`,
        [agentId, ws, createHash("sha256").update(key).digest("hex"), `ase_${twelve}`],
      );
      // $400 a month, $200 cap, approval above $100.
      await tx.query(
        `insert into mandates (workspace_id, agent_id, version, purpose, currency, period,
           budget_minor, single_cap_minor, approval_threshold_minor, payee_rules,
           max_requests_per_hour, active_from, allow_night)
         values ($1, $2, 1, 'Keep our infrastructure paid', 'USD', 'month', 40000, 20000,
           10000, '{"card": {"mode": "allow", "merchants": ["vercel.com"]}}', 60,
           now() - interval '1 day', true)`,
        [ws, agentId],
      );
      // Earlier payments 40 days ago, so the first-payment anomaly check
      // (ADR 0007) does not send every payment to a person.
      for (const minor of [2000, 9000, 9000]) {
        await tx.query(
          `insert into spend_intents (workspace_id, agent_id, mandate_id, idempotency_key,
             request_hash, rail, amount_minor, currency, merchant, task, reason, status, created_at)
           select $1, $2, id, $3, $4, 'card', $5, 'USD', 'vercel.com', 'Earlier', 'Earlier',
             'approved', now() - interval '40 days'
           from mandates where agent_id = $2`,
          [ws, agentId, randomUUID(), "0".repeat(64), minor],
        );
      }
    });
    return { key, agentId };
  }

  const recent = "and created_at > now() - interval '30 days'";

  const post = async (i: number, key: string, minor: string, idem: string) =>
    await apps[i % INSTANCES]!.request("/v1/intents", {
      method: "POST",
      headers: {
        authorization: `Bearer ${key}`,
        "content-type": "application/json",
        "idempotency-key": idem,
      },
      body: JSON.stringify({
        rail: "card",
        amount: { minor, currency: "USD" },
        merchant: "vercel.com",
        task: "Renew the Vercel Pro plan",
        reason: "The plan renews today",
      }),
    });

  it("20 identical requests at once, across instances, make one intent", async () => {
    const { key, agentId } = await makeAgent();
    const idem = randomUUID();
    const responses = await Promise.all(
      Array.from({ length: 20 }, (_, i) => post(i, key, "2000", idem)),
    );
    const ids = new Set<string>();
    for (const res of responses) {
      // 202 for a replay that arrives while the first is with Claude.
      expect([201, 202]).toContain(res.status);
      ids.add(intentResponse.parse(await res.json()).id);
    }
    expect(ids.size).toBe(1);
    const rows = await owner.query<{ n: string }>(
      `select count(*)::text as n from spend_intents where agent_id = $1 ${recent}`,
      [agentId],
    );
    expect(rows[0]?.n).toBe("1");
  });

  it("10 different $90 requests at once never approve more than the $400 budget", async () => {
    const { key, agentId } = await makeAgent();
    // Amounts differ by a cent, so none is a duplicate of another (ADR 0007).
    const responses = await Promise.all(
      Array.from({ length: 10 }, (_, i) => post(i, key, String(9000 + i), randomUUID())),
    );
    const statuses = await Promise.all(
      responses.map(async (r) => intentResponse.parse(await r.json()).status),
    );
    expect(statuses.filter((s) => s === "approved")).toHaveLength(4);
    expect(statuses.filter((s) => s === "blocked")).toHaveLength(6);
    const spent = await owner.query<{ total: string }>(
      `select coalesce(sum(amount_minor), 0)::text as total from spend_intents
       where agent_id = $1 and status = 'approved' ${recent}`,
      [agentId],
    );
    expect(BigInt(spent[0]?.total ?? "0")).toBeLessThanOrEqual(40000n);
  });

  it("a held lock answers 503 with Retry-After, and the same key then succeeds", async () => {
    const { key, agentId } = await makeAgent();
    const idem = randomUUID();
    let release: () => void = () => undefined;
    const held = new Promise<void>((resolve) => (release = resolve));
    let locked: () => void = () => undefined;
    const isLocked = new Promise<void>((resolve) => (locked = resolve));
    // The owner holds the agent's row, as a stuck request would.
    const holder = owner.transaction(async (tx) => {
      await tx.query("select 1 from agents where id = $1 for update", [agentId]);
      locked();
      await held;
    });
    await isLocked;
    const started = Date.now();
    const busy = await post(0, key, "2000", idem);
    const waited = Date.now() - started;
    release();
    await holder;

    expect(busy.status).toBe(503);
    expect(busy.headers.get("retry-after")).toBe("1");
    // lock_timeout is 3 s; statement_timeout (5 s) would also give 503, so time it.
    expect(waited).toBeLessThan(4_500);
    const retry = await post(1, key, "2000", idem);
    expect(retry.status).toBe(201);
    const rows = await owner.query<{ n: string }>(
      `select count(*)::text as n from spend_intents where agent_id = $1 ${recent}`,
      [agentId],
    );
    expect(rows[0]?.n).toBe("1");
  });

  it("racing on the last of the budget while Claude is slow: transaction 2 re-checks", async () => {
    const { key, agentId } = await makeAgent();
    // $300 approved this month, so $100 left; ten $40 requests all reach
    // Claude (each alone fits), and all wait there together.
    await owner.query(
      `insert into spend_intents (workspace_id, agent_id, mandate_id, idempotency_key,
         request_hash, rail, amount_minor, currency, merchant, task, reason, status)
       select $1, $2, id, $3, $4, 'card', 30000, 'USD', 'vercel.com', 'Earlier', 'Earlier',
         'approved' from mandates where agent_id = $2`,
      [workspaceId, agentId, randomUUID(), "0".repeat(64)],
    );
    let release: () => void = () => undefined;
    const held = new Promise<void>((resolve) => (release = resolve));
    checker.gate = () => held;
    try {
      const before = checker.calls;
      const pending = Array.from({ length: 10 }, (_, i) =>
        post(i, key, String(4000 + i), randomUUID()),
      );
      while (checker.calls - before < 10) await new Promise((r) => setTimeout(r, 10));
      release();
      const statuses = await Promise.all(
        (await Promise.all(pending)).map(async (r) => intentResponse.parse(await r.json()).status),
      );
      expect(statuses.filter((s) => s === "approved")).toHaveLength(2);
      const spent = await owner.query<{ total: string }>(
        `select coalesce(sum(amount_minor), 0)::text as total from spend_intents
         where agent_id = $1 and status = 'approved' ${recent}`,
        [agentId],
      );
      expect(BigInt(spent[0]?.total ?? "0")).toBeLessThanOrEqual(40000n);
    } finally {
      checker.gate = () => Promise.resolve();
      release();
    }
  });

  it("ten relocks at once on one expired quote lock exactly one fresh quote (ADR 0008)", async () => {
    const { key, agentId } = await makeAgent();
    // $150 is over the $100 threshold: it waits for a person, with an unlocked quote.
    const res = await post(0, key, "15000", randomUUID());
    const body = intentResponse.parse(await res.json());
    expect(body.status).toBe("awaiting_approval");
    // Two minutes later the quote has expired; every instance re-quotes at once.
    const later = { now: () => instant(Date.now() + 120_000) };
    const fx = mockFxProvider({ now: later.now });
    // Hold each transaction just after it reads the quotes, until all ten have
    // read them or 200 ms pass. Without the agent lock all ten would see no
    // locked quote at once; with it they arrive one at a time.
    let arrived = 0;
    const barrier = async () => {
      arrived += 1;
      const start = Date.now();
      while (arrived < INSTANCES && Date.now() - start < 200) {
        await new Promise((r) => setTimeout(r, 5));
      }
    };
    const gated = (db: (typeof pools)[number]): FxStore => {
      const store: FxStore = postgresIntentStore(db);
      return {
        inWorkspace: (ws, fn) =>
          store.inWorkspace(ws, (tx) =>
            fn({
              ...tx,
              async quotesFor(id) {
                const quotes = await tx.quotesFor(id);
                await barrier();
                return quotes;
              },
            }),
          ),
      };
    };
    const relocks = pools.map((db) =>
      relockFxQuote({ store: gated(db), clock: later, fx, timer: systemTimer }),
    );
    const results = await Promise.all(
      relocks.map((relock) => relock(WorkspaceId(workspaceId), IntentId(body.id))),
    );
    const kinds = results.map((r) => r.kind).sort();
    expect(kinds.filter((k) => k === "locked")).toHaveLength(1);
    expect(kinds.filter((k) => k === "already_locked")).toHaveLength(INSTANCES - 1);
    const rows = await owner.query<{ n: string }>(
      `select count(*)::text as n from fx_quotes q join spend_intents i on i.id = q.intent_id
       where i.agent_id = $1 and q.locked_at is not null`,
      [agentId],
    );
    expect(rows[0]?.n).toBe("1");
  });

  it("reads a pause inside the deciding transaction, under the app's row security (rule 21)", async () => {
    // Its own workspace, so the pause reaches no other test.
    const ws = randomUUID();
    const userId = randomUUID();
    await owner.query("insert into workspaces (id, name) values ($1, 'Pause test')", [ws]);
    await owner.query("insert into auth.users (id) values ($1)", [userId]);
    const { key } = await makeAgent(ws);
    await owner.query(
      "insert into pause_events (workspace_id, action, by_user) values ($1, 'pause', $2)",
      [ws, userId],
    );
    const res = await post(0, key, "2000", randomUUID());
    expect(res.status).toBe(201);
    const body = intentResponse.parse(await res.json());
    expect(body.status).toBe("awaiting_approval");
    expect(body.decision?.checks.at(-1)?.rule).toBe("workspace_paused");
  });
});
