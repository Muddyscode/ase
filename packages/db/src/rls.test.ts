/**
 * Row-level security (ADR 0005, section 2.6): who sees what.
 * Two complete workspaces, A and B, a row in every table each.
 */
import type { PGlite, Transaction } from "@electric-sql/pglite";
import { randomUUID } from "node:crypto";
import { beforeAll, describe, expect, it } from "vitest";
import { as, freshDatabase, type Actor } from "./test-support/pglite";
import { ALL_TABLES, seedWorkspace, type SeededWorkspace } from "./test-support/seed";

let db: PGlite;
let a: SeededWorkspace;
let b: SeededWorkspace;

beforeAll(async () => {
  db = await freshDatabase();
  a = await seedWorkspace(db, "Workspace A");
  b = await seedWorkspace(db, "Workspace B");
});

const wsColumn = (table: string) => (table === "workspaces" ? "id" : "workspace_id");

/** Rows per workspace the actor can see in `table`. */
async function visible(actor: Actor, table: string): Promise<{ a: number; b: number }> {
  return as(db, actor, async (tx) => {
    const r = await tx.query<{ ws: string; n: number }>(
      `select ${wsColumn(table)} as ws, count(*)::int as n from public.${table} group by 1`,
    );
    const count = (id: string) => r.rows.find((row) => row.ws === id)?.n ?? 0;
    return { a: count(a.workspaceId), b: count(b.workspaceId) };
  });
}

/** The error message, or null if `fn` succeeded. Runs inside its own savepoint-free tx. */
async function errorOf(actor: Actor, fn: (tx: Transaction) => Promise<unknown>) {
  try {
    await as(db, actor, fn);
    return null;
  } catch (error) {
    return (error as Error).message;
  }
}

const owner = (): Actor => ({ kind: "member", userId: a.ownerId });
const approver = (): Actor => ({ kind: "member", userId: a.approverId });

describe("a member", () => {
  // The outbox has no member policy at all: it is the worker's.
  const memberTables = ALL_TABLES.filter((t) => t !== "outbox" && t !== "payees");

  it.each(memberTables)("sees only their own workspace in %s", async (table) => {
    const seen = await visible(owner(), table);
    expect(seen.a).toBeGreaterThan(0);
    expect(seen.b).toBe(0);
    const other = await visible({ kind: "member", userId: b.approverId }, table);
    expect(other.a).toBe(0);
    expect(other.b).toBeGreaterThan(0);
  });

  it("sees only their own workspace's payees, through the columns they may read", async () => {
    const rows = await as(
      db,
      approver(),
      async (tx) =>
        (await tx.query<{ workspace_id: string }>("select workspace_id from payees")).rows,
    );
    expect(rows.map((r) => r.workspace_id)).toEqual([a.workspaceId]);
  });

  it("sees no outbox rows", async () => {
    expect(await errorOf(owner(), (tx) => tx.query("select * from outbox"))).toMatch(
      /permission denied/,
    );
  });

  it("who belongs to no workspace sees nothing", async () => {
    const stranger: Actor = { kind: "member", userId: randomUUID() };
    for (const table of memberTables) {
      expect(await visible(stranger, table)).toEqual({ a: 0, b: 0 });
    }
  });
});

describe("the API (ase_app)", () => {
  const app = (workspaceId: string | null): Actor => ({ kind: "app", workspaceId });

  it.each(ALL_TABLES)("with workspace A set sees only A in %s", async (table) => {
    const seen = await visible(app(a.workspaceId), table);
    expect(seen.a).toBeGreaterThan(0);
    expect(seen.b).toBe(0);
  });

  it.each(ALL_TABLES)("with no workspace set sees nothing in %s (fails closed)", async (table) => {
    expect(await visible(app(null), table)).toEqual({ a: 0, b: 0 });
  });

  it("cannot write into another workspace", async () => {
    const err = await errorOf(app(a.workspaceId), (tx) =>
      tx.query("insert into outbox (workspace_id, kind, payload) values ($1, 'x', '{}')", [
        b.workspaceId,
      ]),
    );
    expect(err).toMatch(/row-level security/);
  });

  it("cannot delete anything", async () => {
    const err = await errorOf(app(a.workspaceId), (tx) => tx.query("delete from outbox"));
    expect(err).toMatch(/permission denied/);
  });

  it("rejects a workspace id that is not a uuid instead of guessing", async () => {
    const err = await errorOf(app("not-a-uuid"), (tx) => tx.query("select * from agents"));
    expect(err).toMatch(/uuid/);
  });
});

describe("anonymous callers", () => {
  it.each(ALL_TABLES)("are refused %s outright", async (table) => {
    expect(await errorOf({ kind: "anon" }, (tx) => tx.query(`select * from ${table}`))).toMatch(
      /permission denied/,
    );
  });
});

describe("owner-only writes", () => {
  const mandate = (ws: string) => (tx: Transaction) =>
    tx.query(
      `insert into mandates (workspace_id, agent_id, version, purpose, currency, period,
         budget_minor, single_cap_minor, approval_threshold_minor, payee_rules,
         max_requests_per_hour, active_from)
       values ($1, $2, 3, 'More cloud', 'USD', 'month', 100, 100, 0,
         '{"card": {"mode": "deny", "merchants": []}}', 5, now())`,
      [ws, ws === a.workspaceId ? a.agentId : b.agentId],
    );
  const payee = (ws: string, addedBy: string) => (tx: Transaction) =>
    tx.query(
      `insert into payees (workspace_id, kind, label, biller_id, customer_ref, added_by)
       values ($1, 'biller', 'Office meter', 'ikedc', '450123', $2)`,
      [ws, addedBy],
    );

  it("an owner can create a mandate and a payee", async () => {
    expect(await errorOf(owner(), mandate(a.workspaceId))).toBeNull();
    expect(await errorOf(owner(), payee(a.workspaceId, a.ownerId))).toBeNull();
  });

  it("an approver cannot", async () => {
    expect(await errorOf(approver(), mandate(a.workspaceId))).toMatch(/row-level security/);
    expect(await errorOf(approver(), payee(a.workspaceId, a.approverId))).toMatch(
      /row-level security/,
    );
  });

  it("an owner cannot write into another workspace, or add a payee in someone else's name", async () => {
    expect(await errorOf(owner(), mandate(b.workspaceId))).toMatch(/row-level security/);
    expect(await errorOf(owner(), payee(a.workspaceId, a.approverId))).toMatch(
      /row-level security/,
    );
  });

  it("an approver records only their own decision", async () => {
    const decide = (by: string) => (tx: Transaction) =>
      tx.query(
        `insert into decisions (workspace_id, intent_id, outcome, checks, decided_by)
         values ($1, $2, 'approve', '[]', $3)`,
        [a.workspaceId, a.transferIntentId, by],
      );
    expect(await errorOf(approver(), decide(a.approverId))).toBeNull();
    expect(await errorOf(approver(), decide(a.ownerId))).toMatch(/row-level security/);
    expect(await errorOf(approver(), decide("engine"))).toMatch(/row-level security/);
  });
});

describe("bank account numbers (ADR 0005, A8)", () => {
  it("an approver cannot read the full number, only the last four digits", async () => {
    expect(
      await errorOf(approver(), (tx) => tx.query("select account_number from payees")),
    ).toMatch(/permission denied/);
    const last4 = await as(
      db,
      approver(),
      async (tx) =>
        (await tx.query<{ account_last4: string }>("select account_last4 from payees")).rows,
    );
    expect(last4[0]?.account_last4).toMatch(/^[0-9]{4}$/);
  });

  it("an owner reads it through app.payee_account_number; an approver gets nothing", async () => {
    const read = (actor: Actor) =>
      as(
        db,
        actor,
        async (tx) =>
          (
            await tx.query<{ n: string | null }>("select app.payee_account_number($1) as n", [
              a.payeeId,
            ])
          ).rows[0]?.n,
      );
    expect(await read(owner())).toMatch(/^[0-9]{10}$/);
    expect(await read(approver())).toBeNull();
    expect(await read({ kind: "member", userId: b.ownerId })).toBeNull();
  });
});
