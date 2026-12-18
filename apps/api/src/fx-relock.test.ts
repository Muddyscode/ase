/**
 * RelockFxQuote (ADR 0008, 2.7) through the real Postgres store, on PGlite
 * with every migration, as ase_app. The done-when of Unit 7, end to end:
 * expired quotes are rejected, and a move beyond tolerance triggers review.
 */
import { createHash, randomUUID } from "node:crypto";
import { mockFxProvider, postgresIntentStore, systemTimer } from "@ase/adapters";
import { relockFxQuote, type Clock } from "@ase/application";
import { intentResponse } from "@ase/contracts";
import { IntentId, WorkspaceId, instant } from "@ase/domain";
import { freshDatabase, seedWorkspace, type SeededWorkspace } from "@ase/db/test-support";
import type { PGlite } from "@electric-sql/pglite";
import type { Hono } from "hono";
import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createApp } from "./create-app.js";
import { buildDeps } from "./deps.js";
import { fakeChecker } from "./test-support/fake-checker.js";
import { pgliteDatabase } from "./test-support/pglite-database.js";

let db: PGlite;
let ws: SeededWorkspace;
let app: Hono;
/** Moved forward by tests, to let quotes expire. */
let offsetMs = 0;
const clock: Clock = { now: () => instant(Date.now() + offsetMs) };
const fx = mockFxProvider({ now: () => clock.now() });
let relock: ReturnType<typeof relockFxQuote>;

beforeAll(async () => {
  db = await freshDatabase({ nightPayments: true });
  ws = await seedWorkspace(db, "FX workspace");
  const database = pgliteDatabase(db);
  app = createApp(buildDeps(database, { clock, checker: fakeChecker(), fx }));
  relock = relockFxQuote({ store: postgresIntentStore(database), clock, fx, timer: systemTimer });
});

beforeEach(async () => {
  offsetMs = 0;
  fx.rateMicro = 160_000_000_000n;
  fx.mode = "ok";
  await db.query("update workspaces set fx_tolerance_bps = 200 where id = $1", [ws.workspaceId]);
});

/** An agent with a USD mandate (approval above $100) and three earlier Vercel payments. */
async function makeAgent(): Promise<string> {
  const twelve = randomUUID().replaceAll("-", "").slice(0, 12);
  const key = `ase_sk_${twelve}_${randomUUID().replaceAll("-", "")}`;
  const agentId = randomUUID();
  await db.transaction(async (tx) => {
    await tx.query(
      `insert into agents (id, workspace_id, name, api_key_hash, key_prefix)
       values ($1, $2, 'FX agent', $3, $4)`,
      [agentId, ws.workspaceId, createHash("sha256").update(key).digest("hex"), `ase_${twelve}`],
    );
    await tx.query(
      `insert into mandates (workspace_id, agent_id, version, purpose, currency, period,
         budget_minor, single_cap_minor, approval_threshold_minor, payee_rules,
         max_requests_per_hour, active_from)
       values ($1, $2, 1, 'Keep our infrastructure paid', 'USD', 'month', 100000, 50000,
         10000, '{"card": {"mode": "allow", "merchants": ["vercel.com"]}}', 60,
         now() - interval '1 day')`,
      [ws.workspaceId, agentId],
    );
    for (const minor of [12000, 12000, 12000]) {
      await tx.query(
        `insert into spend_intents (workspace_id, agent_id, mandate_id, idempotency_key,
           request_hash, rail, amount_minor, currency, merchant, task, reason, status, created_at)
         select $1, $2, id, $3, $4, 'card', $5, 'USD', 'vercel.com', 'Earlier', 'Earlier',
           'approved', now() - interval '40 days'
         from mandates where agent_id = $2`,
        [ws.workspaceId, agentId, randomUUID(), "0".repeat(64), minor],
      );
    }
  });
  return key;
}

/** A $120 card: over the $100 threshold, so it waits for a person, with an unlocked quote. */
async function reviewed(): Promise<IntentId> {
  const key = await makeAgent();
  const res = await app.request("/v1/intents", {
    method: "POST",
    headers: {
      authorization: `Bearer ${key}`,
      "content-type": "application/json",
      "idempotency-key": randomUUID(),
    },
    body: JSON.stringify({
      rail: "card",
      amount: { minor: "12000", currency: "USD" },
      merchant: "vercel.com",
      task: "Renew the Vercel Team plan",
      reason: "The plan renews today",
    }),
  });
  const body = intentResponse.parse(await res.json());
  expect(body.status).toBe("awaiting_approval");
  expect(body.fx?.lockedAt).toBeNull();
  return IntentId(body.id);
}

const quoteRows = (intentId: string) =>
  db.query<{ rate_micro: string; locked: boolean }>(
    `select rate_micro::text, locked_at is not null as locked from fx_quotes
     where intent_id = $1 order by created_at, id`,
    [intentId],
  );

const WS = () => WorkspaceId(ws.workspaceId);

describe("expired quotes are rejected", () => {
  it("within its 60 s, the quote the person saw is locked as it is", async () => {
    const id = await reviewed();
    offsetMs = 30_000;
    expect(await relock(WS(), id)).toMatchObject({ kind: "locked", requoted: false });
    expect((await quoteRows(id)).rows).toEqual([{ rate_micro: "160000000000", locked: true }]);
  });

  it("after 60 s it is never locked: a fresh quote is written and locked instead", async () => {
    const id = await reviewed();
    offsetMs = 61_000;
    fx.rateMicro = 161_000_000_000n; // within 2%
    expect(await relock(WS(), id)).toMatchObject({ kind: "locked", requoted: true });
    expect((await quoteRows(id)).rows).toEqual([
      { rate_micro: "160000000000", locked: false },
      { rate_micro: "161000000000", locked: true },
    ]);
  });

  it("the database refuses a late lock even if the code tried (ADR 0008, 2.3)", async () => {
    const id = await reviewed();
    // As ase_app, lock 61 s after the quote was written.
    const late = db.transaction(async (tx) => {
      await tx.exec("set local role ase_app");
      await tx.query("select set_config('app.workspace_id', $1, true)", [ws.workspaceId]);
      await tx.query(
        `update fx_quotes set locked_at = created_at + interval '61 seconds'
         where intent_id = $1`,
        [id],
      );
    });
    await expect(late).rejects.toThrow(/fx_quotes_check|violates check constraint/);
    expect((await quoteRows(id)).rows[0]?.locked).toBe(false);
  });

  it("a second relock finds the quote already locked; the index refuses a second lock", async () => {
    const id = await reviewed();
    await relock(WS(), id);
    expect((await relock(WS(), id)).kind).toBe("already_locked");
    const second = db.query(
      `insert into fx_quotes (workspace_id, intent_id, rate_micro, sell_minor, buy_minor,
         expires_at, locked_at, source, rate_as_of)
       values ($1, $2, 160000000000, 19200000, 12000, now() + interval '60 seconds', now(),
         'mock', now())`,
      [ws.workspaceId, id],
    );
    await expect(second).rejects.toThrow(/fx_quotes_one_locked_idx/);
  });
});

describe("tolerance triggers review", () => {
  it("beyond the workspace's 2%: nothing locked, a new decision says why, still awaiting approval", async () => {
    const id = await reviewed();
    offsetMs = 10 * 60_000;
    fx.rateMicro = 163_200_000_001n; // one micro-kobo past 2%
    const r = await relock(WS(), id);
    expect(r.kind).toBe("rate_moved");
    expect((await quoteRows(id)).rows.every((q) => !q.locked)).toBe(true);
    const decisions = await db.query<{ outcome: string; fx: { code: string } }>(
      `select outcome, checks -> -1 as fx from decisions where intent_id = $1
       order by decided_at, id`,
      [id],
    );
    expect(decisions.rows).toHaveLength(2);
    expect(decisions.rows[1]).toMatchObject({ outcome: "review", fx: { code: "fx_rate_moved" } });
    const status = await db.query<{ status: string }>(
      "select status from spend_intents where id = $1",
      [id],
    );
    expect(status.rows[0]?.status).toBe("awaiting_approval");
  });

  it("a repeat within 60 s does not lock the moved price; accepting that exact quote does (R1)", async () => {
    const id = await reviewed();
    offsetMs = 10 * 60_000;
    fx.rateMicro = 170_000_000_000n;
    const moved = await relock(WS(), id);
    if (moved.kind !== "rate_moved") throw new Error(moved.kind);
    offsetMs += 1_000;
    expect((await relock(WS(), id)).kind).toBe("rate_moved");
    expect((await quoteRows(id)).rows.every((q) => !q.locked)).toBe(true);
    const accepted = await relock(WS(), id, { confirmedQuoteId: moved.quote.id });
    expect(accepted).toMatchObject({ kind: "locked", requoted: false });
    const locked = (await quoteRows(id)).rows.filter((q) => q.locked);
    expect(locked).toEqual([{ rate_micro: "170000000000", locked: true }]);
  });

  it("exactly at 2% the fresh quote is locked", async () => {
    const id = await reviewed();
    offsetMs = 10 * 60_000;
    fx.rateMicro = 163_200_000_000n;
    expect((await relock(WS(), id)).kind).toBe("locked");
  });

  it("the tolerance is the workspace's own: at 0 bps any move is review", async () => {
    const id = await reviewed();
    await db.query("update workspaces set fx_tolerance_bps = 0 where id = $1", [ws.workspaceId]);
    offsetMs = 10 * 60_000;
    fx.rateMicro = 160_000_000_001n;
    expect((await relock(WS(), id)).kind).toBe("rate_moved");
  });

  it("no rate is review too, with nothing locked", async () => {
    const id = await reviewed();
    offsetMs = 10 * 60_000;
    fx.mode = "throw";
    expect(await relock(WS(), id)).toMatchObject({ kind: "rate_unavailable", reason: "error" });
    expect((await quoteRows(id)).rows.every((q) => !q.locked)).toBe(true);
  });

  it("another workspace cannot see the intent", async () => {
    const id = await reviewed();
    const other = await seedWorkspace(db, "Other");
    expect((await relock(WorkspaceId(other.workspaceId), id)).kind).toBe("not_found");
  });
});
