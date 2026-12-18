/**
 * Migration 0030: the API request log, the per-minute key counter, and which
 * key asked for each intent (ADR 0016 rule 41; ADR 0018 section 5, Q1 a).
 */
import { randomUUID } from "node:crypto";
import type { PGlite, Transaction } from "@electric-sql/pglite";
import { beforeAll, describe, expect, it } from "vitest";
import { as, freshDatabase } from "./test-support/pglite";
import { seedWorkspace, type SeededWorkspace } from "./test-support/seed";

let db: PGlite;
let ws: SeededWorkspace;
let other: SeededWorkspace;
let keyId: string;
let otherKeyId: string;
let operator: string;
let sessionId: string;

const app = { kind: "app" as const, workspaceId: null };
const commit = <T>(fn: (tx: Transaction) => Promise<T>) => as(db, app, fn, true);

async function one<T>(sql: string, params: unknown[] = []): Promise<T> {
  const rows = (await commit((tx) => tx.query<T>(sql, params))).rows;
  const row = rows[0];
  if (row === undefined) throw new Error("no row");
  return row;
}

const keyOf = async (agentId: string) =>
  (await db.query<{ id: string }>("select id from api_keys where agent_id = $1", [agentId]))
    .rows[0]!.id;

const log = (path: string, status = 200, workspaceId: string | null = ws.workspaceId) =>
  commit((tx) =>
    tx.query("select app.log_api_request($1, $2, 'GET', $3, $4, null, 12)", [
      workspaceId,
      "ase_abcdef123456",
      path,
      status,
    ]),
  );

const list = (before: number | null = null, limit = 50, workspaceId: string | null = null) =>
  commit(
    async (tx) =>
      (
        await tx.query<{ id: number; path: string }>(
          "select id, path from app.list_api_requests($1, $2, $3, $4, $5)",
          [operator, sessionId, before, limit, workspaceId],
        )
      ).rows,
  );

beforeAll(async () => {
  db = await freshDatabase();
  ws = await seedWorkspace(db, "Requests");
  other = await seedWorkspace(db, "Other");
  keyId = await keyOf(ws.agentId);
  otherKeyId = await keyOf(other.agentId);
  operator = randomUUID();
  await db.query("insert into auth.users (id) values ($1)", [operator]);
  await db.query("insert into operators (user_id) values ($1)", [operator]);
  sessionId = (
    await one<{ id: string }>("select app.start_operator_session($1, 'aal2') as id", [operator])
  ).id;
});

describe("which key asked", () => {
  const copy = (keyFor: string) =>
    db.query(
      `insert into spend_intents
       select (jsonb_populate_record(null::spend_intents, to_jsonb(s) || jsonb_build_object(
         'id', gen_random_uuid(), 'idempotency_key', 'copy-' || gen_random_uuid(),
         'api_key_id', $2::uuid))).*
       from spend_intents s where id = $1`,
      [ws.cardIntentId, keyFor],
    );

  it("is null on existing intents and must be a key of the intent's own workspace", async () => {
    const before = await db.query<{ api_key_id: string | null }>(
      "select api_key_id from spend_intents where id = $1",
      [ws.cardIntentId],
    );
    expect(before.rows[0]!.api_key_id).toBeNull();
    await expect(copy(otherKeyId)).rejects.toThrow(/spend_intents_api_key_fk/);
    await copy(keyId);
  });
});

describe("request log", () => {
  it("keeps only safe fields", async () => {
    await log("/v1/intents");
    await expect(log("/v1/intents?amount=5")).rejects.toThrow(/check/);
    await expect(log("no-slash")).rejects.toThrow(/check/);
    await expect(
      commit((tx) =>
        tx.query("select app.log_api_request($1, 'Bearer abc', 'GET', '/v1', 200, null, 1)", [
          ws.workspaceId,
        ]),
      ),
    ).rejects.toThrow(/check/);
  });

  it("is closed to the API's own role except through the functions", async () => {
    await expect(commit((tx) => tx.query("select * from api_requests"))).rejects.toThrow(
      /permission denied/,
    );
    await expect(commit((tx) => tx.query("select * from key_request_minutes"))).rejects.toThrow(
      /permission denied/,
    );
  });

  it("lists newest first in pages of at most 50, for an open console session only", async () => {
    for (let i = 0; i < 55; i++)
      await log(`/v1/page/${i}`, 200, i % 2 ? other.workspaceId : ws.workspaceId);
    const first = await list(null, 500);
    expect(first).toHaveLength(50);
    expect(first[0]!.id).toBeGreaterThan(first[1]!.id);
    const next = await list(first[49]!.id, 50);
    expect(next.length).toBeGreaterThan(0);
    expect(next[0]!.id).toBeLessThan(first[49]!.id);
    const mine = await list(null, 50, other.workspaceId);
    expect(mine.every((r) => r.path.startsWith("/v1/page/"))).toBe(true);

    await expect(
      commit((tx) =>
        tx.query("select * from app.list_api_requests($1, $2)", [ws.ownerId, sessionId]),
      ),
    ).rejects.toThrow(/no open console session/);
    await commit((tx) =>
      tx.query("select app.end_operator_session($1, $2)", [sessionId, operator]),
    );
    await expect(list()).rejects.toThrow(/no open console session/);
  });
});

describe("requests a minute", () => {
  it("counts per key and per minute", async () => {
    const at = "2026-12-16T10:00:05Z";
    const count = async (key: string, when: string) =>
      (await one<{ n: number }>("select app.count_key_request($1, $2) as n", [key, when])).n;
    expect(await count(keyId, at)).toBe(1);
    expect(await count(keyId, "2026-12-16T10:00:59Z")).toBe(2);
    expect(await count(otherKeyId, at)).toBe(1);
    expect(await count(keyId, "2026-12-16T10:01:00Z")).toBe(1);
  });

  it("prunes counters after an hour and log rows after 30 days", async () => {
    await db.query(
      // Relative to the prune time below, not to today, so the test does not age.
      "update api_requests set at = timestamptz '2026-12-16T11:30:00Z' - interval '31 days' where path = '/v1/intents'",
    );
    await commit((tx) => tx.query("select app.prune_request_log('2026-12-16T11:30:00Z')"));
    const minutes = await db.query("select 1 from key_request_minutes");
    expect(minutes.rows).toHaveLength(0);
    const old = await db.query("select 1 from api_requests where path = '/v1/intents'");
    expect(old.rows).toHaveLength(0);
  });
});
