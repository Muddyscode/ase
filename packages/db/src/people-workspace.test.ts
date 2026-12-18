/**
 * Migration 0031: people's names and memberships for the API, the workspace's
 * people, renaming a workspace, and the log lines for rename, onboarding and
 * audience changes (ADR 0018, 4.2).
 */
import { randomUUID } from "node:crypto";
import type { PGlite, Transaction } from "@electric-sql/pglite";
import { beforeAll, describe, expect, it } from "vitest";
import { as, freshDatabase } from "./test-support/pglite";
import { seedWorkspace, type SeededWorkspace } from "./test-support/seed";

let db: PGlite;
let a: SeededWorkspace;
let b: SeededWorkspace;
let outsider: string;

const inApp = <T>(workspaceId: string | null, fn: (tx: Transaction) => Promise<T>) =>
  as(db, { kind: "app", workspaceId }, fn, true);

beforeAll(async () => {
  db = await freshDatabase();
  a = await seedWorkspace(db, "Alpha");
  b = await seedWorkspace(db, "Beta");
  outsider = randomUUID();
  await db.query("insert into auth.users (id) values ($1)", [outsider]);
  await db.query(
    `update auth.users set email = 'ada@example.com',
       raw_user_meta_data = '{"name": "Ada"}' where id = $1`,
    [a.ownerId],
  );
  await db.query(`insert into members (workspace_id, user_id, role) values ($1, $2, 'payer')`, [
    b.workspaceId,
    a.ownerId,
  ]);
});

describe("app.person_memberships and app.person_profile", () => {
  it("lists every workspace a person is in, oldest first, with role and limit", async () => {
    const rows = await inApp(
      null,
      async (tx) =>
        (
          await tx.query<{ workspace_name: string; role: string }>(
            "select workspace_name, role from app.person_memberships($1)",
            [a.ownerId],
          )
        ).rows,
    );
    expect(rows).toEqual([
      { workspace_name: "Alpha", role: "owner" },
      { workspace_name: "Beta", role: "payer" },
    ]);
    const none = await inApp(null, (tx) =>
      tx.query("select * from app.person_memberships($1)", [outsider]),
    );
    expect(none.rows).toEqual([]);
  });

  it("answers the email and the name from the sign-up metadata", async () => {
    const row = await inApp(
      null,
      async (tx) =>
        (
          await tx.query<{ email: string; name: string | null }>(
            "select email, name from app.person_profile($1)",
            [a.ownerId],
          )
        ).rows[0],
    );
    expect(row).toEqual({ email: "ada@example.com", name: "Ada" });
  });
});

describe("app.workspace_people", () => {
  it("names only the current workspace's people", async () => {
    const ids = await inApp(a.workspaceId, async (tx) =>
      (await tx.query<{ user_id: string }>("select user_id from app.workspace_people()")).rows.map(
        (r) => r.user_id,
      ),
    );
    expect(ids).toContain(a.ownerId);
    expect(ids).not.toContain(b.ownerId);
    expect(ids).not.toContain(outsider);
  });
});

describe("renaming and the log", () => {
  it("lets the app rename the workspace it is in, and logs who did", async () => {
    await inApp(a.workspaceId, async (tx) => {
      await tx.query("select set_config('app.actor_user_id', $1, true)", [a.ownerId]);
      await tx.query("update workspaces set name = 'Alpha Ltd' where id = $1", [a.workspaceId]);
    });
    const log = await db.query<{ actor_id: string; details: unknown }>(
      "select actor_id, details from workspace_events where workspace_id = $1 and action = 'rename_workspace'",
      [a.workspaceId],
    );
    expect(log.rows).toEqual([
      { actor_id: a.ownerId, details: { from: "Alpha", to: "Alpha Ltd" } },
    ]);
  });

  it("cannot rename another workspace", async () => {
    await inApp(a.workspaceId, (tx) =>
      tx.query("update workspaces set name = 'Taken' where id = $1", [b.workspaceId]),
    );
    const name = await db.query<{ name: string }>("select name from workspaces where id = $1", [
      b.workspaceId,
    ]);
    expect(name.rows[0]?.name).toBe("Beta");
  });

  it("logs onboarding once, then an audience change as a change", async () => {
    await inApp(b.workspaceId, (tx) =>
      tx.query("update workspaces set audience = 'founder', onboarded_at = now() where id = $1", [
        b.workspaceId,
      ]),
    );
    await inApp(b.workspaceId, (tx) =>
      tx.query("update workspaces set audience = 'business' where id = $1", [b.workspaceId]),
    );
    const log = await db.query<{ action: string; details: unknown }>(
      `select action, details from workspace_events where workspace_id = $1
         and action in ('onboard', 'change_audience') order by seq`,
      [b.workspaceId],
    );
    expect(log.rows).toEqual([
      { action: "onboard", details: { audience: "founder" } },
      { action: "change_audience", details: { from: "founder", to: "business" } },
    ]);
  });
});
