/**
 * Migration 0022: the approval ladder, night payments and bank-detail
 * changes (ADR 0016 rules 11 to 13; ADR 0017).
 */
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import { beforeAll, describe, expect, it } from "vitest";
import { loadMigrations, migrate } from "./migrate";
import { as, freshDatabase, MIGRATIONS_DIR, pgliteTarget } from "./test-support/pglite";
import { seedWorkspace, type SeededWorkspace } from "./test-support/seed";

let db: PGlite;
let a: SeededWorkspace;
let b: SeededWorkspace;
let account = 0;

const nextAccount = () => `09${String(++account).padStart(8, "0")}`;

async function inWorkspace<T>(workspaceId: string, sql: string, params: unknown[] = []) {
  return as(
    db,
    { kind: "app", workspaceId },
    async (tx) => (await tx.query<T>(sql, params)).rows,
    true,
  );
}

async function asMember<T>(userId: string, sql: string, params: unknown[] = []) {
  return as(
    db,
    { kind: "member", userId },
    async (tx) => (await tx.query<T>(sql, params)).rows,
    true,
  );
}

interface Ladder {
  version: number;
  single_approver_max_minor: number;
  night_starts: string;
  night_ends: string;
  timezone: string;
  bank_change_hold_hours: number;
  created_by: string | null;
}

const ladderOf = async (ws: string) =>
  (await inWorkspace<Ladder>(ws, "select * from app.current_ladder($1)", [ws]))[0];

const addLadder = (ws: SeededWorkspace, version: number, extra = "", values: unknown[] = []) =>
  inWorkspace(
    ws.workspaceId,
    `insert into approval_ladders (workspace_id, version, created_by${extra ? `, ${extra}` : ""})
     values ($1, $2, $3${values.map((_, i) => `, $${i + 4}`).join("")})`,
    [ws.workspaceId, version, ws.ownerId, ...values],
  );

async function addPayee(ws: SeededWorkspace, replaces: string | null, bankCode = "058") {
  const rows = await inWorkspace<{ id: string; account_number: string }>(
    ws.workspaceId,
    `insert into payees (workspace_id, kind, label, bank_code, account_number, verified_name,
       added_by, active_from, replaces_payee_id)
     values ($1, 'bank_account', 'Supplier', $2, $3, 'ADA SUPPLIES', $4, now(), $5)
     returning id, account_number`,
    [ws.workspaceId, bankCode, nextAccount(), ws.ownerId, replaces],
  );
  const row = rows[0];
  if (row === undefined) throw new Error("no payee");
  return row;
}

const statusOf = async (ws: string, payee: string) =>
  (await inWorkspace<{ status: string }>(ws, "select status from payees where id = $1", [payee]))[0]
    ?.status;

beforeAll(async () => {
  db = await freshDatabase();
  a = await seedWorkspace(db, "Ladder A");
  b = await seedWorkspace(db, "Ladder B");
});

describe("the ladder", () => {
  it("is written as version 1 with the defaults when a workspace is made", async () => {
    expect(await ladderOf(a.workspaceId)).toMatchObject({
      version: 1,
      single_approver_max_minor: 500000000,
      night_starts: "22:00:00",
      night_ends: "06:00:00",
      timezone: "Africa/Lagos",
      bank_change_hold_hours: 24,
      created_by: null,
    });
  });

  it("is given to workspaces that existed before the migration", async () => {
    const old = await PGlite.create();
    await old.exec(
      readFileSync(new URL("./test-support/supabase-standin.sql", import.meta.url), "utf8"),
    );
    const all = await loadMigrations(MIGRATIONS_DIR);
    const before = all.filter((m) => m.name < "0022");
    await migrate(pgliteTarget(old), before);
    const ws = randomUUID();
    await old.query("insert into workspaces (id, name) values ($1, 'Old')", [ws]);
    await migrate(pgliteTarget(old), all);
    const rows = await old.query<{ version: number }>(
      "select version from approval_ladders where workspace_id = $1",
      [ws],
    );
    expect(rows.rows).toEqual([{ version: 1 }]);
    await old.close();
  });

  it("changes by adding the next version, and the newest applies", async () => {
    await addLadder(b, 2, "single_approver_max_minor, night_starts", [300000000, "23:00"]);
    expect(await ladderOf(b.workspaceId)).toMatchObject({
      version: 2,
      single_approver_max_minor: 300000000,
      night_starts: "23:00:00",
      created_by: b.ownerId,
    });
  });

  it("refuses a version out of order", async () => {
    await expect(addLadder(a, 3)).rejects.toThrow(/next ladder version must be 2, got 3/);
    await expect(addLadder(a, 1)).rejects.toThrow(/next ladder version must be 2/);
  });

  it("is never edited or deleted", async () => {
    await expect(db.query("update approval_ladders set night_ends = '07:00'")).rejects.toThrow();
    await expect(db.query("delete from approval_ladders")).rejects.toThrow();
  });

  it("refuses a time zone Postgres does not know", async () => {
    await expect(addLadder(a, 2, "timezone", ["Lagos/Nowhere"])).rejects.toThrow(/time zone/);
  });

  it("refuses an empty night", async () => {
    await expect(addLadder(a, 2, "night_starts, night_ends", ["22:00", "22:00"])).rejects.toThrow(
      /check constraint/,
    );
  });

  it("holds a bank change for 24 to 168 hours", async () => {
    await expect(addLadder(a, 2, "bank_change_hold_hours", [12])).rejects.toThrow(
      /check constraint/,
    );
    await expect(addLadder(a, 2, "bank_change_hold_hours", [169])).rejects.toThrow(
      /check constraint/,
    );
  });

  it("cannot be written into another workspace", async () => {
    await expect(
      inWorkspace(
        a.workspaceId,
        "insert into approval_ladders (workspace_id, version) values ($1, 3)",
        [b.workspaceId],
      ),
    ).rejects.toThrow(/row-level security/);
  });

  it("is read by members of the workspace only", async () => {
    const own = await asMember<{ workspace_id: string }>(
      a.approverId,
      "select workspace_id from approval_ladders",
    );
    expect(new Set(own.map((r) => r.workspace_id))).toEqual(new Set([a.workspaceId]));
    await expect(
      asMember(a.ownerId, "insert into approval_ladders (workspace_id, version) values ($1, 2)", [
        a.workspaceId,
      ]),
    ).rejects.toThrow(/permission denied/);
  });
});

describe("night payments on a mandate", () => {
  it("are on unless the mandate says otherwise (0049)", async () => {
    const rows = await inWorkspace<{ allow_night: boolean }>(
      a.workspaceId,
      "select allow_night from mandates where id = $1",
      [a.ngnMandateId],
    );
    expect(rows).toEqual([{ allow_night: true }]);
  });

  it("change only with a new mandate version", async () => {
    await expect(
      db.query("update mandates set allow_night = false where id = $1", [a.ngnMandateId]),
    ).rejects.toThrow(/a mandate is never edited/);
  });
});

describe("changing a payee's bank details", () => {
  it("adds a new payee, disables the old one and records the last 4 digits", async () => {
    const old = await addPayee(a, null);
    const fresh = await addPayee(a, old.id, "044");
    expect(await statusOf(a.workspaceId, old.id)).toBe("disabled");
    expect(await statusOf(a.workspaceId, fresh.id)).toBe("cooling_off");
    const changes = await inWorkspace<Record<string, string>>(
      a.workspaceId,
      `select old_payee_id, new_payee_id, old_bank_code, old_last4, new_bank_code, new_last4,
         changed_by from payee_detail_changes where new_payee_id = $1`,
      [fresh.id],
    );
    expect(changes).toEqual([
      {
        old_payee_id: old.id,
        new_payee_id: fresh.id,
        old_bank_code: "058",
        old_last4: old.account_number.slice(-4),
        new_bank_code: "044",
        new_last4: fresh.account_number.slice(-4),
        changed_by: a.ownerId,
      },
    ]);
  });

  it("never stores the old full account number in the record", async () => {
    const columns = await db.query<{ column_name: string }>(
      `select column_name from information_schema.columns
       where table_schema = 'public' and table_name = 'payee_detail_changes'`,
    );
    expect(columns.rows.map((c) => c.column_name)).not.toContain("old_account_number");
  });

  it("replaces a payee only once", async () => {
    const old = await addPayee(a, null);
    await addPayee(a, old.id);
    await expect(addPayee(a, old.id)).rejects.toThrow(/duplicate key/);
  });

  it("refuses the same details", async () => {
    const old = await addPayee(a, null);
    await expect(
      inWorkspace(
        a.workspaceId,
        `insert into payees (workspace_id, kind, label, bank_code, account_number, verified_name,
           added_by, active_from, replaces_payee_id)
         values ($1, 'bank_account', 'Same', '058', $2, 'ADA SUPPLIES', $3, now(), $4)`,
        [a.workspaceId, old.account_number, a.ownerId, old.id],
      ),
    ).rejects.toThrow(/same as the old ones/);
  });

  it("refuses a payee from another workspace", async () => {
    const other = await addPayee(b, null);
    await expect(addPayee(a, other.id)).rejects.toThrow(/not in this workspace|foreign key/);
    expect(await statusOf(b.workspaceId, other.id)).toBe("cooling_off");
  });

  it("refuses a biller", async () => {
    const biller = await inWorkspace<{ id: string }>(
      a.workspaceId,
      `insert into payees (workspace_id, kind, label, biller_id, customer_ref, added_by, active_from)
       values ($1, 'biller', 'Power', 'ikedc', 'M-1', $2, now()) returning id`,
      [a.workspaceId, a.ownerId],
    );
    await expect(addPayee(a, biller[0]?.id ?? null)).rejects.toThrow(/only a bank account payee/);
  });

  it("works for an owner signed in to the dashboard", async () => {
    const old = await addPayee(a, null);
    await asMember(
      a.ownerId,
      `insert into payees (workspace_id, kind, label, bank_code, account_number, verified_name,
         added_by, replaces_payee_id)
       values ($1, 'bank_account', 'New bank', '044', $2, 'ADA SUPPLIES', $3, $4)`,
      [a.workspaceId, nextAccount(), a.ownerId, old.id],
    );
    expect(await statusOf(a.workspaceId, old.id)).toBe("disabled");
    const seen = await asMember<{ n: number }>(
      a.approverId,
      "select count(*)::int as n from payee_detail_changes where old_payee_id = $1",
      [old.id],
    );
    expect(seen).toEqual([{ n: 1 }]);
  });

  it("keeps the record append-only and out of reach of other workspaces", async () => {
    await expect(db.query("delete from payee_detail_changes")).rejects.toThrow();
    const seen = await inWorkspace<{ n: number }>(
      b.workspaceId,
      "select count(*)::int as n from payee_detail_changes",
    );
    expect(seen).toEqual([{ n: 0 }]);
    await expect(
      inWorkspace(
        a.workspaceId,
        `insert into payee_detail_changes (workspace_id, old_payee_id, new_payee_id,
           old_bank_code, old_last4, new_bank_code, new_last4, changed_by)
         values ($1, $2, $2, '058', '0000', '058', '0001', $3)`,
        [a.workspaceId, a.payeeId, a.ownerId],
      ),
    ).rejects.toThrow(/permission denied/);
  });
});

describe("a new payee", () => {
  const settled = () =>
    inWorkspace<{ settled: boolean }>(
      a.workspaceId,
      "select app.payee_has_settled($1, $2) as settled",
      [a.workspaceId, a.payeeId],
    );

  it("is new until a payment to it settles", async () => {
    expect(await settled()).toEqual([{ settled: false }]);
    await db.query("update spend_intents set status = 'settled' where id = $1", [
      a.sendingIntentId,
    ]);
    expect(await settled()).toEqual([{ settled: true }]);
  });

  it("is not known through another workspace's payments", async () => {
    const rows = await inWorkspace<{ settled: boolean }>(
      b.workspaceId,
      "select app.payee_has_settled($1, $2) as settled",
      [a.workspaceId, a.payeeId],
    );
    expect(rows).toEqual([{ settled: false }]);
  });
});
