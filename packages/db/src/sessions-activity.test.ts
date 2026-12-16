/**
 * Migration 0029: console sessions (ADR 0016 rules 45 and 46) and the
 * workspace activity log (rule 24 and the activity screen).
 */
import { randomUUID } from "node:crypto";
import type { PGlite, Transaction } from "@electric-sql/pglite";
import { beforeAll, describe, expect, it } from "vitest";
import { as, freshDatabase } from "./test-support/pglite";
import { seedWorkspace, type SeededWorkspace } from "./test-support/seed";

let db: PGlite;
let ws: SeededWorkspace;
let other: SeededWorkspace;
let operator: string;

const app = { kind: "app" as const, workspaceId: null };
const commit = <T>(fn: (tx: Transaction) => Promise<T>) => as(db, app, fn, true);
const hash = (s: string) => Buffer.from(s).toString("hex").padEnd(64, "0").slice(0, 64);

async function one<T>(sql: string, params: unknown[]): Promise<T> {
  const rows = (await commit((tx) => tx.query<T>(sql, params))).rows;
  const row = rows[0];
  if (row === undefined) throw new Error("no row");
  return row;
}

async function events(workspaceId: string) {
  return (
    await db.query<{
      actor_kind: string;
      actor_id: string | null;
      action: string;
      subject_id: string | null;
      details: Record<string, unknown>;
    }>(
      `select actor_kind, actor_id, action, subject_id, details from workspace_events
       where workspace_id = $1 order by seq`,
      [workspaceId],
    )
  ).rows;
}

async function lastEvent(workspaceId: string) {
  const all = await events(workspaceId);
  return all[all.length - 1];
}

beforeAll(async () => {
  db = await freshDatabase();
  ws = await seedWorkspace(db, "Activity");
  other = await seedWorkspace(db, "Other");
  operator = randomUUID();
  await db.query("insert into auth.users (id) values ($1)", [operator]);
  await db.query("insert into operators (user_id) values ($1)", [operator]);
});

describe("console sessions", () => {
  const start = (user: string, aal: string) =>
    one<{ id: string }>("select app.start_operator_session($1, $2) as id", [user, aal]);
  const touch = async (id: string, user: string, at: string) =>
    (
      await one<{ ok: boolean }>("select app.touch_operator_session($1, $2, $3) as ok", [
        id,
        user,
        at,
      ])
    ).ok;
  const session = async (id: string) =>
    (
      await db.query<{ end_reason: string | null }>(
        "select end_reason from operator_sessions where id = $1",
        [id],
      )
    ).rows[0];

  it("start only for an operator with both factors, and are logged", async () => {
    await expect(start(ws.ownerId, "aal2")).rejects.toThrow(/not an operator/);
    await expect(start(operator, "aal1")).rejects.toThrow(/authenticator code/);
    const { id } = await start(operator, "aal2");
    const log = await db.query("select action from admin_actions where target_id = $1", [id]);
    expect(log.rows).toEqual([{ action: "start_session" }]);
  });

  it("end after 30 minutes idle", async () => {
    const { id } = await start(operator, "aal2");
    const t0 = Date.now();
    const at = (min: number) => new Date(t0 + min * 60_000).toISOString();
    expect(await touch(id, operator, at(20))).toBe(true);
    expect(await touch(id, operator, at(45))).toBe(true);
    expect(await touch(id, operator, at(76))).toBe(false);
    expect(await session(id)).toEqual({ end_reason: "idle" });
    expect(await touch(id, operator, at(77))).toBe(false);
  });

  it("end 8 hours after they start, however busy", async () => {
    const { id } = await start(operator, "aal2");
    const t0 = Date.now();
    for (let min = 25; min < 480; min += 25) {
      expect(await touch(id, operator, new Date(t0 + min * 60_000).toISOString())).toBe(true);
    }
    expect(await touch(id, operator, new Date(t0 + 481 * 60_000).toISOString())).toBe(false);
    expect(await session(id)).toEqual({ end_reason: "time_limit" });
  });

  it("belong to one person, and end for good when signed out", async () => {
    const { id } = await start(operator, "aal2");
    const now = new Date().toISOString();
    expect(await touch(id, ws.ownerId, now)).toBe(false);
    expect(
      (await one<{ ok: boolean }>("select app.end_operator_session($1, $2) as ok", [id, operator]))
        .ok,
    ).toBe(true);
    expect(await touch(id, operator, now)).toBe(false);
    await expect(
      db.query("update operator_sessions set ended_at = null, end_reason = null where id = $1", [
        id,
      ]),
    ).rejects.toThrow(/stays ended/);
  });

  it("are not readable by the app or by people", async () => {
    await expect(commit((tx) => tx.query("select 1 from operator_sessions"))).rejects.toThrow(
      /permission denied/,
    );
    await expect(
      as(db, { kind: "member", userId: operator }, (tx) =>
        tx.query("select 1 from operator_sessions"),
      ),
    ).rejects.toThrow(/permission denied/);
  });
});

describe("the activity log", () => {
  it("records a pause and a resume with who did it", async () => {
    await db.query(
      "insert into pause_events (workspace_id, action, by_user) values ($1, 'pause', $2)",
      [ws.workspaceId, ws.ownerId],
    );
    expect(await lastEvent(ws.workspaceId)).toEqual({
      actor_kind: "user",
      actor_id: ws.ownerId,
      action: "pause",
      subject_id: null,
      details: {},
    });
    await db.query(
      "insert into pause_events (workspace_id, action, by_user) values ($1, 'resume', $2)",
      [ws.workspaceId, ws.ownerId],
    );
    expect((await lastEvent(ws.workspaceId))?.action).toBe("resume");
  });

  it("records a role change with the person the API acts for", async () => {
    await as(
      db,
      { kind: "app", workspaceId: ws.workspaceId },
      async (tx) => {
        await tx.query("select set_config('app.actor_user_id', $1, true)", [ws.ownerId]);
        await tx.query(
          "update members set approval_limit_minor = 100000000 where workspace_id = $1 and user_id = $2",
          [ws.workspaceId, ws.approverId],
        );
      },
      true,
    );
    expect(await lastEvent(ws.workspaceId)).toEqual({
      actor_kind: "user",
      actor_id: ws.ownerId,
      action: "change_member",
      subject_id: ws.approverId,
      details: {
        role: "approver",
        approval_limit_minor: 100000000,
        was_role: "approver",
        was_approval_limit_minor: 500000000,
      },
    });
  });

  it("names the database itself when no person acted", async () => {
    const someone = randomUUID();
    await db.query("insert into auth.users (id) values ($1)", [someone]);
    await db.query("insert into members (workspace_id, user_id, role) values ($1, $2, 'payer')", [
      ws.workspaceId,
      someone,
    ]);
    expect(await lastEvent(ws.workspaceId)).toMatchObject({
      actor_kind: "system",
      actor_id: null,
      action: "add_member",
      subject_id: someone,
    });
  });

  it("records an invitation without the email address", async () => {
    const rows = await db.query<{ id: string }>(
      `insert into invitations (workspace_id, email, role, token_hash, invited_by)
       values ($1, 'new@example.com', 'payer', $2, $3) returning id`,
      [ws.workspaceId, hash("invite"), ws.ownerId],
    );
    expect(await lastEvent(ws.workspaceId)).toEqual({
      actor_kind: "user",
      actor_id: ws.ownerId,
      action: "invite",
      subject_id: rows.rows[0]?.id,
      details: { role: "payer" },
    });
  });

  it("records a new approval ladder, but not the first one", async () => {
    const fresh = await seedWorkspace(db, "Ladder");
    expect(await events(fresh.workspaceId)).not.toContainEqual(
      expect.objectContaining({ action: "change_ladder" }),
    );
    await db.query(
      "insert into approval_ladders (workspace_id, version, created_by) values ($1, 2, $2)",
      [fresh.workspaceId, fresh.ownerId],
    );
    expect(await lastEvent(fresh.workspaceId)).toMatchObject({
      actor_id: fresh.ownerId,
      action: "change_ladder",
      details: { version: 2 },
    });
  });

  it("records keys by prefix, never by hash", async () => {
    const all = await events(ws.workspaceId);
    const made = all.find((e) => e.action === "create_key");
    expect(typeof made?.details.key_prefix).toBe("string");
    expect(JSON.stringify(made?.details)).not.toMatch(/[0-9a-f]{64}/);
  });

  it("records an upload", async () => {
    const id = randomUUID();
    await db.query(
      `insert into documents (id, workspace_id, kind, file_name, mime, size_bytes, sha256,
         storage_path, uploaded_by)
       values ($1, $2, 'invoice', 'Invoice 12.pdf', 'application/pdf', 10, $3, $4, $5)`,
      [id, ws.workspaceId, hash(id), `${ws.workspaceId}/${id}`, ws.ownerId],
    );
    expect(await lastEvent(ws.workspaceId)).toEqual({
      actor_kind: "user",
      actor_id: ws.ownerId,
      action: "upload",
      subject_id: id,
      details: { kind: "invoice", file_name: "Invoice 12.pdf" },
    });
  });

  it("never changes", async () => {
    await expect(db.query("update workspace_events set action = 'x'")).rejects.toThrow();
    await expect(db.query("delete from workspace_events")).rejects.toThrow();
  });

  it("is read by members of the workspace only", async () => {
    const mine = await as(db, { kind: "member", userId: ws.ownerId }, (tx) =>
      tx.query<{ workspace_id: string }>("select distinct workspace_id from workspace_events"),
    );
    expect(mine.rows).toEqual([{ workspace_id: ws.workspaceId }]);
    const theirs = await as(db, { kind: "member", userId: other.ownerId }, (tx) =>
      tx.query("select 1 from workspace_events where workspace_id = $1", [ws.workspaceId]),
    );
    expect(theirs.rows).toEqual([]);
  });
});
