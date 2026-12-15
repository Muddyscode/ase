/**
 * Migration 0018: a person's workspace from their user id, held intents past
 * their deadline, and the record of a person's approve or reject (ADR 0013).
 */
import type { PGlite } from "@electric-sql/pglite";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import { as, freshDatabase, MIGRATIONS_DIR } from "./test-support/pglite";
import { seedWorkspace, type SeededWorkspace } from "./test-support/seed";

let db: PGlite;
let a: SeededWorkspace;
let b: SeededWorkspace;
let oldHeld: string;
let newHeld: string;

const app = { kind: "app", workspaceId: null } as const;

async function held(ws: SeededWorkspace, key: string, ageHours: number): Promise<string> {
  const rows = await db.query<{ id: string }>(
    `insert into spend_intents (workspace_id, agent_id, mandate_id, idempotency_key,
       request_hash, rail, amount_minor, currency, merchant, task, reason, status, created_at)
     values ($1, $2, $3, $4, repeat('c', 64), 'card', 2000, 'USD', 'vercel.com',
       'Deploy', 'Renewal', 'awaiting_approval', now() - make_interval(hours => $5))
     returning id`,
    [ws.workspaceId, ws.agentId, ws.usdMandateId, key, ageHours],
  );
  const id = rows.rows[0]?.id;
  if (id === undefined) throw new Error("no intent");
  return id;
}

beforeAll(async () => {
  db = await freshDatabase();
  a = await seedWorkspace(db, "Workspace A");
  b = await seedWorkspace(db, "Workspace B");
  oldHeld = await held(a, "held-old-a", 30);
  newHeld = await held(b, "held-new-b", 1);
});

describe("app.member_workspaces", () => {
  it("finds a person's workspace and role as ase_app, with no workspace set", async () => {
    const rows = await as(
      db,
      app,
      async (tx) =>
        (await tx.query("select * from app.member_workspaces($1)", [a.approverId])).rows,
    );
    expect(rows).toEqual([{ workspace_id: a.workspaceId, role: "approver" }]);
  });

  it("returns nothing for someone who is not a member", async () => {
    const rows = await as(
      db,
      app,
      async (tx) =>
        (
          await tx.query("select * from app.member_workspaces($1)", [
            "00000000-0000-4000-8000-000000000000",
          ])
        ).rows,
    );
    expect(rows).toEqual([]);
  });

  it.each([
    { kind: "anon" } as const,
    { kind: "member", userId: "00000000-0000-4000-8000-000000000000" } as const,
  ])("cannot be called by %o", async (actor) => {
    await expect(
      as(db, actor, (tx) =>
        tx.query("select * from app.member_workspaces('00000000-0000-4000-8000-000000000000')"),
      ),
    ).rejects.toThrow(/permission denied/);
  });
});

describe("app.held_intents_due", () => {
  it("lists held intents older than the cut-off, across workspaces, and no others", async () => {
    const rows = await as(
      db,
      app,
      async (tx) =>
        (
          await tx.query<{ id: string; workspace_id: string }>(
            "select * from app.held_intents_due(now() - interval '24 hours', 100)",
          )
        ).rows,
    );
    expect(rows).toContainEqual({ id: oldHeld, workspace_id: a.workspaceId });
    expect(rows.map((r) => r.id)).not.toContain(newHeld);
  });

  it("never returns more than 100", async () => {
    const rows = await as(
      db,
      app,
      async (tx) => (await tx.query("select * from app.held_intents_due(now(), 100000)")).rows,
    );
    expect(rows.length).toBeLessThanOrEqual(100);
  });

  it("lets ase_app expire a held intent inside its workspace", async () => {
    await as(db, { kind: "app", workspaceId: a.workspaceId }, async (tx) => {
      const moved = await tx.query(
        "update spend_intents set status = 'expired' where id = $1 and status = 'awaiting_approval' returning id",
        [oldHeld],
      );
      expect(moved.rows).toHaveLength(1);
      throw new Error("rolled back");
    }).catch((e: unknown) => {
      if (!(e instanceof Error) || e.message !== "rolled back") throw e;
    });
  });
});

describe("member_actions", () => {
  const insert = (workspaceId: string, key: string) =>
    as(db, { kind: "app", workspaceId: a.workspaceId }, (tx) =>
      tx.query(
        `insert into member_actions (workspace_id, user_id, idempotency_key, request_hash,
           http_status, response) values ($1, $2, $3, repeat('a', 64), 200, '{"ok":true}')`,
        [workspaceId, a.approverId, key],
      ),
    );

  it("keeps one answer per person and key", async () => {
    await insert(a.workspaceId, "approve-key-1");
    const twice = as(db, { kind: "app", workspaceId: a.workspaceId }, async (tx) => {
      for (let i = 0; i < 2; i++) {
        await tx.query(
          `insert into member_actions (workspace_id, user_id, idempotency_key, request_hash,
             http_status, response) values ($1, $2, 'approve-key-1', repeat('a', 64), 200, '{}')`,
          [a.workspaceId, a.approverId],
        );
      }
    });
    await expect(twice).rejects.toThrow(/duplicate key/);
  });

  it("cannot be written for another workspace", async () => {
    await expect(insert(b.workspaceId, "approve-key-2")).rejects.toThrow(/row-level security/);
  });

  it("is append-only", async () => {
    await expect(
      as(db, { kind: "app", workspaceId: a.workspaceId }, (tx) =>
        tx.query("update member_actions set http_status = 500"),
      ),
    ).rejects.toThrow();
  });
});

describe("running 0018 again", () => {
  // On ase-dev these objects were made once outside the runner, so the runner
  // meets them already there. The file has to run over them without error and
  // leave them working.
  it("runs over its own objects and keeps them", async () => {
    const sql = readFileSync(join(MIGRATIONS_DIR, "0018_member_access.sql"), "utf8");
    await db.exec(sql);
    const rows = await as(db, app, (tx) =>
      tx.query<{ workspace_id: string }>("select * from app.member_workspaces($1)", [a.approverId]),
    );
    expect(rows.rows.map((r) => r.workspace_id)).toEqual([a.workspaceId]);
    await expect(
      as(db, { kind: "app", workspaceId: a.workspaceId }, (tx) =>
        tx.query("update member_actions set http_status = 500"),
      ),
    ).rejects.toThrow();
  });
});
