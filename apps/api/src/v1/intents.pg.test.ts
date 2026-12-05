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
import { postgresDatabase } from "@ase/adapters";
import { intentResponse } from "@ase/contracts";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createApp } from "../create-app.js";
import { buildDeps } from "../deps.js";

const OWNER_URL = process.env["TEST_PG_OWNER_URL"];
const APP_URL = process.env["TEST_PG_APP_URL"];
const INSTANCES = 10;

describe.skipIf(OWNER_URL === undefined || APP_URL === undefined)("on real Postgres", () => {
  const owner = postgresDatabase(OWNER_URL ?? "");
  const pools = Array.from({ length: INSTANCES }, () => postgresDatabase(APP_URL ?? ""));
  const apps = pools.map((db) => createApp(buildDeps(db)));
  const workspaceId = randomUUID();

  beforeAll(async () => {
    await owner.query("insert into workspaces (id, name) values ($1, 'Race test')", [workspaceId]);
  });

  afterAll(async () => {
    await Promise.all([owner.end(), ...pools.map((p) => p.end())]);
  });

  async function makeAgent(): Promise<{ key: string; agentId: string }> {
    const twelve = randomUUID().replaceAll("-", "").slice(0, 12);
    const key = `ase_sk_${twelve}_${randomUUID().replaceAll("-", "")}`;
    const agentId = randomUUID();
    await owner.transaction(async (tx) => {
      await tx.query(
        `insert into agents (id, workspace_id, name, api_key_hash, key_prefix)
         values ($1, $2, 'Race agent', $3, $4)`,
        [agentId, workspaceId, createHash("sha256").update(key).digest("hex"), `ase_${twelve}`],
      );
      // $400 a month, $200 cap, approval above $100.
      await tx.query(
        `insert into mandates (workspace_id, agent_id, version, purpose, currency, period,
           budget_minor, single_cap_minor, approval_threshold_minor, payee_rules,
           max_requests_per_hour, active_from)
         values ($1, $2, 1, 'Keep our infrastructure paid', 'USD', 'month', 40000, 20000,
           10000, '{"card": {"mode": "allow", "merchants": ["vercel.com"]}}', 60,
           now() - interval '1 day')`,
        [workspaceId, agentId],
      );
    });
    return { key, agentId };
  }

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
      expect(res.status).toBe(201);
      ids.add(intentResponse.parse(await res.json()).id);
    }
    expect(ids.size).toBe(1);
    const rows = await owner.query<{ n: string }>(
      "select count(*)::text as n from spend_intents where agent_id = $1",
      [agentId],
    );
    expect(rows[0]?.n).toBe("1");
  });

  it("10 different $90 requests at once never approve more than the $400 budget", async () => {
    const { key, agentId } = await makeAgent();
    const responses = await Promise.all(
      Array.from({ length: 10 }, (_, i) => post(i, key, "9000", randomUUID())),
    );
    const statuses = await Promise.all(
      responses.map(async (r) => intentResponse.parse(await r.json()).status),
    );
    expect(statuses.filter((s) => s === "approved")).toHaveLength(4);
    expect(statuses.filter((s) => s === "blocked")).toHaveLength(6);
    const spent = await owner.query<{ total: string }>(
      `select coalesce(sum(amount_minor), 0)::text as total from spend_intents
       where agent_id = $1 and status = 'approved'`,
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
      "select count(*)::text as n from spend_intents where agent_id = $1",
      [agentId],
    );
    expect(rows[0]?.n).toBe("1");
  });
});
