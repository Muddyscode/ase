/**
 * Migration 0041: a balance a person types in, for runway.
 */
import { randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import { beforeAll, describe, expect, it } from "vitest";
import { as, freshDatabase } from "./test-support/pglite";
import { seedWorkspace, type SeededWorkspace } from "./test-support/seed";

let db: PGlite;
let a: SeededWorkspace;
let b: SeededWorkspace;
let developer: string;
let viewer: string;

async function person(ws: SeededWorkspace, role: string) {
  const id = randomUUID();
  await db.query("insert into auth.users (id) values ($1)", [id]);
  await db.query("insert into members (workspace_id, user_id, role) values ($1, $2, $3)", [
    ws.workspaceId,
    id,
    role,
  ]);
  return id;
}

const type = (ws: SeededWorkspace, by: string, minor: number | string, currency = "NGN") =>
  as(
    db,
    { kind: "app", workspaceId: ws.workspaceId },
    async (tx) =>
      (
        await tx.query<{ id: string }>(
          `insert into typed_balances (workspace_id, currency, amount_minor, typed_by)
           values ($1, $2, $3, $4) returning id`,
          [ws.workspaceId, currency, minor, by],
        )
      ).rows[0]!.id,
    true,
  );

beforeAll(async () => {
  db = await freshDatabase();
  a = await seedWorkspace(db, "Balances A");
  b = await seedWorkspace(db, "Balances B");
  developer = await person(a, "developer");
  viewer = await person(a, "finance_viewer");
});

describe("typing a balance", () => {
  it("is open to every role that sees the money", async () => {
    await type(a, a.ownerId, 125_000_000);
    await type(a, a.approverId, 0);
    await type(a, viewer, 5000, "USD");
  });

  it("is closed to developers and to people outside the workspace", async () => {
    await expect(type(a, developer, 100)).rejects.toThrow(/sees the money/);
    await expect(type(a, b.ownerId, 100)).rejects.toThrow(/sees the money/);
  });

  it("refuses a negative figure or an unknown currency", async () => {
    await expect(type(a, a.ownerId, -1)).rejects.toThrow();
    await expect(type(a, a.ownerId, 100, "EUR")).rejects.toThrow();
  });

  it("can't be changed or deleted afterwards", async () => {
    const id = await type(a, a.ownerId, 900);
    await expect(
      db.query("update typed_balances set amount_minor = 1 where id = $1", [id]),
    ).rejects.toThrow(/append-only/);
    await expect(db.query("delete from typed_balances where id = $1", [id])).rejects.toThrow(
      /append-only/,
    );
  });

  it("stays inside its workspace", async () => {
    await type(b, b.ownerId, 777);
    const seen = await as(
      db,
      { kind: "app", workspaceId: b.workspaceId },
      async (tx) =>
        (await tx.query<{ workspace_id: string }>("select workspace_id from typed_balances")).rows,
      true,
    );
    expect(seen.length).toBeGreaterThan(0);
    expect(seen.every((r) => r.workspace_id === b.workspaceId)).toBe(true);
  });

  it("is readable by members who see the money, not by developers", async () => {
    const rows = (userId: string) =>
      as(
        db,
        { kind: "member", userId },
        async (tx) =>
          (await tx.query<{ workspace_id: string }>("select workspace_id from typed_balances"))
            .rows,
        true,
      );
    expect((await rows(viewer)).length).toBeGreaterThan(0);
    expect((await rows(viewer)).every((r) => r.workspace_id === a.workspaceId)).toBe(true);
    expect(await rows(developer)).toEqual([]);
  });
});
