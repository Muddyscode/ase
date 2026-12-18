/**
 * Migration 0035: the console's reads (ADR 0018, 4.10). Operators only,
 * across every workspace, read only, newest first.
 */
import { randomUUID } from "node:crypto";
import type { PGlite, Transaction } from "@electric-sql/pglite";
import { beforeAll, describe, expect, it } from "vitest";
import { as, freshDatabase } from "./test-support/pglite";
import { seedWorkspace, type SeededWorkspace } from "./test-support/seed";

let db: PGlite;
let a: SeededWorkspace;
let b: SeededWorkspace;
let operator: string;
let otherOperator: string;

const app = { kind: "app" as const, workspaceId: null };
const run = <T>(sql: string, params: unknown[]) =>
  as(db, app, (tx: Transaction) => tx.query<T>(sql, params), true).then((r) => r.rows);

beforeAll(async () => {
  db = await freshDatabase();
  a = await seedWorkspace(db, "Kola Foods");
  b = await seedWorkspace(db, "Ada Stores");
  operator = randomUUID();
  otherOperator = randomUUID();
  for (const id of [operator, otherOperator]) {
    await db.query("insert into auth.users (id) values ($1)", [id]);
    await db.query("insert into operators (user_id) values ($1)", [id]);
  }
});

describe("console reads (0035)", () => {
  it("refuses anyone who isn't an operator", async () => {
    for (const sql of [
      "select * from app.console_overview($1, now())",
      "select * from app.console_workspaces($1, null, null, null, 10)",
      "select * from app.console_key_requests($1, null, null, null, null, 10)",
      "select * from app.console_api_requests($1, null, null, null, 10)",
      "select * from app.console_actions($1, null, null, 10)",
    ]) {
      await expect(run(sql, [a.ownerId])).rejects.toThrow(/not an operator/);
    }
  });

  it("sees every workspace, one by id, a page at a time", async () => {
    const all = await run<{ id: string; name: string; members: string; paused: boolean }>(
      "select * from app.console_workspaces($1, null, null, null, 10)",
      [operator],
    );
    expect(all.map((w) => w.name)).toEqual(["Ada Stores", "Kola Foods"]);
    expect(all[0]).toMatchObject({ members: 2, paused: false });
    const [first] = await run<{ id: string; created_ms: string }>(
      "select * from app.console_workspaces($1, null, null, null, 1)",
      [operator],
    );
    const next = await run<{ id: string }>(
      "select * from app.console_workspaces($1, null, $2, $3, 10)",
      [operator, first?.created_ms, first?.id],
    );
    expect(next.map((w) => w.id)).toEqual([a.workspaceId]);
    const one = await run<{ id: string }>(
      "select * from app.console_workspaces($1, $2, null, null, 10)",
      [operator, b.workspaceId],
    );
    expect(one.map((w) => w.id)).toEqual([b.workspaceId]);
  });

  it("sees key requests from everywhere, and counts the waiting ones", async () => {
    await run(
      `select app.request_key('public_page', null, null, 'ada@example.com', 'Ada', null,
         'Try it', 'sandbox', array['payments:create'])`,
      [],
    );
    const waiting = await run<{ source: string; email: string; status: string }>(
      "select * from app.console_key_requests($1, null, 'pending', null, null, 10)",
      [operator],
    );
    expect(waiting).toEqual([
      expect.objectContaining({ source: "public_page", email: "ada@example.com" }),
    ]);
    const [overview] = await run<{ workspaces: string; waiting_key_requests: string }>(
      "select * from app.console_overview($1, now() - interval '1 day')",
      [operator],
    );
    expect(overview).toMatchObject({ workspaces: 2, waiting_key_requests: 1 });
  });

  it("shows each operator only their own actions", async () => {
    await run("select app.start_operator_session($1, 'aal2')", [operator]);
    await run("select app.start_operator_session($1, 'aal2')", [otherOperator]);
    const mine = await run<{ action: string }>(
      "select * from app.console_actions($1, null, null, 10)",
      [operator],
    );
    expect(mine.map((x) => x.action)).toEqual(["start_session"]);
  });

  it("reads the request log, by workspace if asked", async () => {
    await run("select app.log_api_request($1, 'person', 'GET', '/v1/me', 200, null, 4)", [
      a.workspaceId,
    ]);
    await run("select app.log_api_request($1, 'person', 'GET', '/v1/me', 200, null, 5)", [
      b.workspaceId,
    ]);
    const onlyA = await run<{ workspace_id: string; path: string }>(
      "select * from app.console_api_requests($1, $2, null, null, 10)",
      [operator, a.workspaceId],
    );
    expect(onlyA).toEqual([expect.objectContaining({ workspace_id: a.workspaceId })]);
  });
});
