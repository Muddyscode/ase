/**
 * Migration 0009: agent lookup before the workspace is known, and blocked
 * intents without a mandate (ADR 0006, section 2.6).
 */
import type { PGlite } from "@electric-sql/pglite";
import { beforeAll, describe, expect, it } from "vitest";
import { as, freshDatabase } from "./test-support/pglite";
import { seedWorkspace, type SeededWorkspace } from "./test-support/seed";

let db: PGlite;
let a: SeededWorkspace;

beforeAll(async () => {
  db = await freshDatabase();
  a = await seedWorkspace(db, "Workspace A");
});

describe("app.authenticate_agent", () => {
  it("finds an agent by prefix as ase_app, with no workspace set", async () => {
    // Read the prefix first: PGlite has one connection, so no query may run
    // outside the transaction below while it is open.
    const prefix = (
      await db.query<{ key_prefix: string }>("select key_prefix from agents where id = $1", [
        a.agentId,
      ])
    ).rows[0]?.key_prefix;
    const rows = await as(
      db,
      { kind: "app", workspaceId: null },
      async (tx) => (await tx.query("select * from app.authenticate_agent($1)", [prefix])).rows,
    );
    expect(rows).toEqual([
      expect.objectContaining({
        agent_id: a.agentId,
        workspace_id: a.workspaceId,
        status: "active",
      }),
    ]);
  });

  it("returns nothing for an unknown prefix", async () => {
    const rows = await as(
      db,
      { kind: "app", workspaceId: null },
      async (tx) => (await tx.query("select * from app.authenticate_agent('ase_nobody')")).rows,
    );
    expect(rows).toEqual([]);
  });

  it.each([
    { kind: "anon" } as const,
    { kind: "member", userId: "00000000-0000-4000-8000-000000000000" } as const,
  ])("cannot be called by %o", async (actor) => {
    await expect(
      as(db, actor, (tx) => tx.query("select * from app.authenticate_agent('ase_test1')")),
    ).rejects.toThrow(/permission denied/);
  });
});

describe("spend intents without a mandate", () => {
  const insert = (status: string) =>
    db.transaction(async (tx) => {
      await tx.query(
        `insert into spend_intents (workspace_id, agent_id, mandate_id, idempotency_key,
           request_hash, rail, amount_minor, currency, merchant, task, reason, status)
         values ($1, $2, null, $3, repeat('c', 64), 'card', 100, 'USD', 'vercel.com',
           'Deploy', 'Renewal', $4)`,
        [a.workspaceId, a.agentId, `no-mandate-${status}-${Math.random()}`, status],
      );
      throw new Error("rolled back");
    });

  it.each(["submitted", "evaluating", "blocked"])("may be %s", async (status) => {
    await expect(insert(status)).rejects.toThrow(/rolled back/);
  });

  it.each(["approved", "awaiting_approval", "settled"])("may never be %s", async (status) => {
    await expect(insert(status)).rejects.toThrow(/spend_intents_mandate_unless_blocked/);
  });
});

describe("ase_app", () => {
  it("can log in, and still cannot bypass RLS", async () => {
    const { rows } = await db.query<{ rolcanlogin: boolean; rolbypassrls: boolean }>(
      "select rolcanlogin, rolbypassrls from pg_roles where rolname = 'ase_app'",
    );
    expect(rows).toEqual([{ rolcanlogin: true, rolbypassrls: false }]);
  });
});

describe("spend intents naming a payee outside the workspace", () => {
  const insert = (status: string, payee: string | null, unknown: string | null) =>
    db.transaction(async (tx) => {
      await tx.query(
        `insert into spend_intents (workspace_id, agent_id, mandate_id, idempotency_key,
           request_hash, rail, amount_minor, currency, payee_id, unknown_payee_id, task,
           reason, status)
         values ($1, $2, $3, $4, repeat('c', 64), 'transfer', 100, 'NGN', $5, $6,
           'Pay rider', 'Delivered', $7)`,
        [
          a.workspaceId,
          a.agentId,
          a.ngnMandateId,
          `unknown-${Math.random()}`,
          payee,
          unknown,
          status,
        ],
      );
      throw new Error("rolled back");
    });
  const stranger = "00000000-0000-4000-8000-000000000001";

  it("may be recorded as blocked with the id it named", async () => {
    await expect(insert("blocked", null, stranger)).rejects.toThrow(/rolled back/);
  });

  it("may never be approved", async () => {
    await expect(insert("approved", null, stranger)).rejects.toThrow(
      /spend_intents_unknown_payee_only_blocked/,
    );
  });

  it("names one payee, never both kinds", async () => {
    await expect(insert("blocked", a.payeeId, stranger)).rejects.toThrow(/spend_intents_one_payee/);
  });

  it("a transfer still names a payee of some kind", async () => {
    await expect(insert("blocked", null, null)).rejects.toThrow(/spend_intents_card_or_payee/);
  });
});
