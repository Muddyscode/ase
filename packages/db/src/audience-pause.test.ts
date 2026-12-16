/**
 * Migration 0020: who a workspace is for, its onboarding answers, and
 * pausing (ADR 0016 rules 1 to 4 and 20 to 24; ADR 0017).
 */
import { randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import { beforeAll, describe, expect, it } from "vitest";
import { as, freshDatabase } from "./test-support/pglite";
import { seedWorkspace, type SeededWorkspace } from "./test-support/seed";

let db: PGlite;
let a: SeededWorkspace;
let b: SeededWorkspace;
const operator = randomUUID();
const stranger = randomUUID();

const inA = () => ({ kind: "app", workspaceId: a.workspaceId }) as const;

async function asApp<T>(workspaceId: string | null, sql: string, params: unknown[] = []) {
  return as(
    db,
    { kind: "app", workspaceId },
    async (tx) => (await tx.query<T>(sql, params)).rows,
    true,
  );
}

async function audience(id: string): Promise<string | null> {
  const rows = await db.query<{ audience: string | null }>(
    "select audience from workspaces where id = $1",
    [id],
  );
  return rows.rows[0]?.audience ?? null;
}

beforeAll(async () => {
  db = await freshDatabase();
  a = await seedWorkspace(db, "Workspace A");
  b = await seedWorkspace(db, "Workspace B");
  await db.query("insert into auth.users (id) values ($1), ($2)", [operator, stranger]);
  await db.query("insert into operators (user_id) values ($1)", [operator]);
});

describe("audience and onboarding", () => {
  it("starts empty", async () => {
    const rows = await db.query(
      "select audience, onboarding, onboarded_at from workspaces where id = $1",
      [a.workspaceId],
    );
    expect(rows.rows[0]).toEqual({ audience: null, onboarding: {}, onboarded_at: null });
  });

  it("refuses an audience that is not one of the three", async () => {
    await expect(
      asApp(a.workspaceId, "update workspaces set audience = 'family' where id = $1", [
        a.workspaceId,
      ]),
    ).rejects.toThrow(/check constraint/);
  });

  it("refuses onboarding answers that are not an object", async () => {
    await expect(
      asApp(a.workspaceId, "update workspaces set onboarding = '[1]' where id = $1", [
        a.workspaceId,
      ]),
    ).rejects.toThrow(/check constraint/);
  });

  it("lets the app save onboarding for its own workspace only", async () => {
    await asApp(
      a.workspaceId,
      `update workspaces set audience = 'founder', onboarding = '{"team":"2-10"}',
         onboarded_at = now() where id = $1`,
      [a.workspaceId],
    );
    expect(await audience(a.workspaceId)).toBe("founder");
    const other = await asApp(
      a.workspaceId,
      "update workspaces set audience = 'business' where id = $1 returning id",
      [b.workspaceId],
    );
    expect(other).toEqual([]);
    expect(await audience(b.workspaceId)).toBeNull();
  });

  it("lets the owner change the audience before any settled payment", async () => {
    await asApp(a.workspaceId, "update workspaces set audience = 'business' where id = $1", [
      a.workspaceId,
    ]);
    expect(await audience(a.workspaceId)).toBe("business");
  });

  it("never clears a set audience", async () => {
    await expect(
      asApp(a.workspaceId, "update workspaces set audience = null where id = $1", [a.workspaceId]),
    ).rejects.toThrow(/never cleared/);
  });

  describe("after the first settled live payment", () => {
    beforeAll(async () => {
      await db.query("update spend_intents set status = 'settled' where id = $1", [
        a.sendingIntentId,
      ]);
    });

    it("refuses the app's change", async () => {
      await expect(
        asApp(a.workspaceId, "update workspaces set audience = 'household' where id = $1", [
          a.workspaceId,
        ]),
      ).rejects.toThrow(/fixed after the first settled live payment/);
      expect(await audience(a.workspaceId)).toBe("business");
    });

    it("still saves other onboarding answers", async () => {
      await asApp(
        a.workspaceId,
        `update workspaces set onboarding = '{"team":"11-50"}' where id = $1`,
        [a.workspaceId],
      );
    });

    it("refuses someone who is not an operator", async () => {
      await expect(
        asApp(null, "select app.admin_set_audience($1, $2, 'household', 'Asked by the owner')", [
          stranger,
          a.workspaceId,
        ]),
      ).rejects.toThrow(/not an operator/);
    });

    it("refuses an operator's change with no reason", async () => {
      await expect(
        asApp(null, "select app.admin_set_audience($1, $2, 'household', ' ')", [
          operator,
          a.workspaceId,
        ]),
      ).rejects.toThrow(/reason is required/);
    });

    it("lets an operator change it, and logs the change", async () => {
      await asApp(
        null,
        "select app.admin_set_audience($1, $2, 'household', 'Asked by the owner')",
        [operator, a.workspaceId],
      );
      expect(await audience(a.workspaceId)).toBe("household");
      const log = await db.query(
        "select action, target_id, details from admin_actions where operator_id = $1",
        [operator],
      );
      expect(log.rows).toEqual([
        {
          action: "set_audience",
          target_id: a.workspaceId,
          details: { from: "business", to: "household", reason: "Asked by the owner" },
        },
      ]);
    });
  });
});

describe("pausing", () => {
  const state = async (workspaceId: string, at?: string) =>
    (
      await asApp<{ paused: boolean; paused_until: string | null; paused_since: string | null }>(
        workspaceId,
        at === undefined
          ? "select * from app.pause_state($1)"
          : "select * from app.pause_state($1, $2)",
        at === undefined ? [workspaceId] : [workspaceId, at],
      )
    )[0];

  const pause = (until: string | null, createdAt: string) =>
    db.query(
      "insert into pause_events (workspace_id, action, until, by_user, created_at) values ($1, 'pause', $2, $3, $4)",
      [b.workspaceId, until, b.ownerId, createdAt],
    );

  it("is not paused with no events", async () => {
    expect(await state(b.workspaceId)).toEqual({
      paused: false,
      paused_until: null,
      paused_since: null,
    });
  });

  it("is paused until the time given, then not", async () => {
    await pause("2030-01-01T09:00:00Z", "2030-01-01T08:00:00Z");
    expect((await state(b.workspaceId, "2030-01-01T08:30:00Z"))?.paused).toBe(true);
    expect((await state(b.workspaceId, "2030-01-01T09:00:00Z"))?.paused).toBe(false);
  });

  it("is paused until resumed when no time is given", async () => {
    await pause(null, "2030-01-02T08:00:00Z");
    expect((await state(b.workspaceId, "2031-01-01T00:00:00Z"))?.paused).toBe(true);
    await db.query(
      "insert into pause_events (workspace_id, action, by_user, created_at) values ($1, 'resume', $2, '2030-01-02T10:00:00Z')",
      [b.workspaceId, b.ownerId],
    );
    expect((await state(b.workspaceId, "2030-01-02T09:00:00Z"))?.paused).toBe(true);
    expect((await state(b.workspaceId, "2030-01-02T11:00:00Z"))?.paused).toBe(false);
  });

  it("lets the app pause its own workspace and read it back", async () => {
    await asApp(
      a.workspaceId,
      "insert into pause_events (workspace_id, action, by_user) values ($1, 'pause', $2)",
      [a.workspaceId, a.ownerId],
    );
    expect(await state(a.workspaceId)).toMatchObject({ paused: true, paused_until: null });
  });

  it("does not let the app pause or read another workspace", async () => {
    await expect(
      asApp(
        a.workspaceId,
        "insert into pause_events (workspace_id, action, by_user) values ($1, 'pause', $2)",
        [b.workspaceId, b.ownerId],
      ),
    ).rejects.toThrow(/row-level security/);
    const seen = await as(
      db,
      inA(),
      async (tx) =>
        (
          await tx.query<{ paused: boolean }>(
            "select * from app.pause_state($1, '2031-01-01T00:00:00Z')",
            [b.workspaceId],
          )
        ).rows,
    );
    expect(seen[0]?.paused).toBe(false);
  });

  it.each([
    [
      "a resume with a time",
      "insert into pause_events (workspace_id, action, until, by_user) values ($1, 'resume', now() + interval '1 hour', $2)",
    ],
    [
      "a pause that ends before it starts",
      "insert into pause_events (workspace_id, action, until, by_user) values ($1, 'pause', now() - interval '1 hour', $2)",
    ],
    [
      "an unknown action",
      "insert into pause_events (workspace_id, action, by_user) values ($1, 'stop', $2)",
    ],
  ])("refuses %s", async (_name, sql) => {
    await expect(db.query(sql, [b.workspaceId, b.ownerId])).rejects.toThrow(/check constraint/);
  });

  it("never changes or loses an event", async () => {
    await expect(db.query("update pause_events set until = null")).rejects.toThrow();
    await expect(db.query("delete from pause_events")).rejects.toThrow();
  });

  it("is hidden from people and the public", async () => {
    await expect(
      as(db, { kind: "member", userId: b.ownerId }, (tx) => tx.query("select * from pause_events")),
    ).rejects.toThrow(/permission denied/);
    await expect(
      as(db, { kind: "anon" }, (tx) => tx.query("select * from pause_events")),
    ).rejects.toThrow(/permission denied/);
  });
});
