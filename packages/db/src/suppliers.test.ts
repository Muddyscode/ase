/**
 * Migration 0051: branches, suppliers and bills (ADR 0021, rules 5 to 14).
 * The database holds the rules even if the API has a bug.
 */
import { randomUUID } from "node:crypto";
import type { PGlite, Transaction } from "@electric-sql/pglite";
import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { as, freshDatabase } from "./test-support/pglite";
import { seedWorkspace, type SeededWorkspace } from "./test-support/seed";

let db: PGlite;
let a: SeededWorkspace;
let b: SeededWorkspace;
let payer: string;
let developer: string;
let account = 0;
/** A fresh supplier for each test, with its payee. */
let supplier: string;
let payee: string;

const DAY = 86_400_000;
const lagosDay = (days: number) =>
  new Date(Date.now() + 3_600_000 + days * DAY).toISOString().slice(0, 10);

const app = <T>(fn: (tx: Transaction) => Promise<T>, ws = a) =>
  as(db, { kind: "app", workspaceId: ws.workspaceId }, fn, true);

const insert = async (sql: string, params: unknown[], ws = a) =>
  app(async (tx) => (await tx.query<{ id: string }>(sql, params)).rows[0]!.id, ws);

async function person(role: string) {
  const id = randomUUID();
  await db.query("insert into auth.users (id) values ($1)", [id]);
  await db.query("insert into members (workspace_id, user_id, role) values ($1, $2, $3)", [
    a.workspaceId,
    id,
    role,
  ]);
  return id;
}

const addPayee = (replaces: string | null = null) => {
  account += 1;
  return insert(
    `insert into payees (workspace_id, kind, label, bank_code, account_number, verified_name,
       added_by, replaces_payee_id, active_from)
     values ($1, 'bank_account', 'Mama Nkechi Foods', '058', $2, 'NKECHI FOODS LTD', $3, $4, now())
     returning id`,
    [a.workspaceId, String(5_000_000_000 + account), a.ownerId, replaces],
  );
};

const addSupplier = (payeeId: string, by = a.ownerId) =>
  insert(
    "insert into suppliers (workspace_id, payee_id, added_by) values ($1, $2, $3) returning id",
    [a.workspaceId, payeeId, by],
  );

const sayYes = (over: { payeeId?: string; by?: string; version?: number; minor?: number } = {}) =>
  insert(
    `insert into supplier_terms (workspace_id, supplier_id, version, payee_id,
       weekly_allowance_minor, set_by) values ($1, $2, $3, $4, $5, $6) returning id`,
    [
      a.workspaceId,
      supplier,
      over.version ?? 1,
      over.payeeId ?? payee,
      over.minor ?? 15_000_000,
      over.by ?? a.ownerId,
    ],
  );

const addBranch = (name: string, by = a.ownerId) =>
  insert("insert into branches (workspace_id, name, created_by) values ($1, $2, $3) returning id", [
    a.workspaceId,
    name,
    by,
  ]);

interface BillInput {
  branch?: string | null;
  minor?: number;
  dueOn?: string;
  invoice?: string | null;
  by?: string;
  replaces?: string | null;
  key?: string;
  repeatOf?: string | null;
}
const addBill = (over: BillInput = {}) =>
  insert(
    `insert into supplier_bills (workspace_id, supplier_id, branch_id, amount_minor, due_on,
       invoice_number, recorded_by, replaces_bill_id, idempotency_key, repeat_of)
     values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10) returning id`,
    [
      a.workspaceId,
      supplier,
      over.branch ?? null,
      over.minor ?? 8_500_000,
      over.dueOn ?? lagosDay(4),
      over.invoice ?? null,
      over.by ?? a.ownerId,
      over.replaces ?? null,
      over.key ?? randomUUID(),
      over.repeatOf ?? null,
    ],
  );

const cancel = (id: string, by = a.ownerId) =>
  app((tx) =>
    tx.query(
      `update supplier_bills set status = 'cancelled', cancelled_by = $2, cancelled_at = now()
       where id = $1`,
      [id, by],
    ),
  );

const stop = (by: string) =>
  app((tx) =>
    tx.query("update suppliers set stopped_by = $2, stopped_at = now() where id = $1", [
      supplier,
      by,
    ]),
  );

const one = async <T>(sql: string, params: unknown[]) =>
  (await db.query<T>(sql, params)).rows[0] as T;

beforeAll(async () => {
  db = await freshDatabase();
  a = await seedWorkspace(db, "Iya Eko Kitchens");
  b = await seedWorkspace(db, "Other Ltd");
  payer = await person("payer");
  developer = await person("developer");
});

beforeEach(async () => {
  payee = await addPayee();
  supplier = await addSupplier(payee);
});

describe("branches", () => {
  it("are added by owners only, with one open branch per name", async () => {
    await expect(addBranch("Ikeja", payer)).rejects.toThrow(/only an owner/);
    const id = await addBranch("Ikeja");
    await expect(addBranch("IKEJA")).rejects.toThrow(/branches_one_open_name/);
    await app((tx) => tx.query("update branches set closed_at = now() where id = $1", [id]));
    await addBranch("Ikeja");
    await expect(
      db.query("update branches set closed_at = null where id = $1", [id]),
    ).rejects.toThrow(/stays closed/);
  });

  it("are never renamed or deleted", async () => {
    const id = await addBranch("Surulere");
    await expect(db.query("update branches set name = 'Aba' where id = $1", [id])).rejects.toThrow(
      /never edited/,
    );
    await expect(db.query("delete from branches where id = $1", [id])).rejects.toThrow(
      /never deleted/,
    );
  });
});

describe("suppliers", () => {
  it("are suggested by owners and payers, once per live bank account", async () => {
    await addSupplier(await addPayee(), payer);
    await expect(addSupplier(await addPayee(), a.approverId)).rejects.toThrow(/owner or payer/);
    await expect(addSupplier(payee)).rejects.toThrow(/unique/);
    await expect(addSupplier(b.payeeId)).rejects.toThrow(/live bank account/);
    const old = await addPayee();
    await addPayee(old);
    await expect(addSupplier(old)).rejects.toThrow(/live bank account/);
  });

  it("get their yes from an owner only (rule 6)", async () => {
    for (const by of [payer, a.approverId, b.ownerId]) {
      await expect(sayYes({ by })).rejects.toThrow(/only an owner/);
    }
    await sayYes({ minor: 0 });
    await expect(sayYes({ version: 2, minor: -1 })).rejects.toThrow(/check/);
    await expect(sayYes({ version: 3 })).rejects.toThrow(/numbered in order/);
    await sayYes({ version: 2 });
  });

  it("keep every yes as it was", async () => {
    const id = await sayYes();
    await expect(
      db.query("update supplier_terms set weekly_allowance_minor = 1 where id = $1", [id]),
    ).rejects.toThrow(/append-only/);
    await expect(db.query("delete from supplier_terms where id = $1", [id])).rejects.toThrow(
      /append-only/,
    );
  });

  it("follow new bank details, which the old yes does not cover (rule 9)", async () => {
    await sayYes();
    const next = await addPayee(payee);
    const row = await one<{ payee_id: string }>("select payee_id from suppliers where id = $1", [
      supplier,
    ]);
    expect(row.payee_id).toBe(next);
    await expect(sayYes({ version: 2 })).rejects.toThrow(/different account now/);
    await sayYes({ version: 2, payeeId: next });
  });

  it("never move to an account that did not replace theirs", async () => {
    const other = await addPayee();
    await expect(
      db.query("update suppliers set payee_id = $2 where id = $1", [supplier, other]),
    ).rejects.toThrow(/only when its payee is replaced/);
    // The API can't even try: it may not write the column.
    await expect(
      app((tx) => tx.query("update suppliers set payee_id = $2 where id = $1", [supplier, other])),
    ).rejects.toThrow(/permission denied/);
  });

  it("are stopped by an owner, and started again only by an owner's new yes", async () => {
    await sayYes();
    await expect(stop(payer)).rejects.toThrow(/only an owner stops/);
    await stop(a.ownerId);
    await expect(addBill()).rejects.toThrow(/takes no new bills/);
    await expect(
      app((tx) =>
        tx.query("update suppliers set stopped_by = null, stopped_at = null where id = $1", [
          supplier,
        ]),
      ),
    ).rejects.toThrow(/new yes/);
    await sayYes({ version: 2 });
    await addBill();
  });
});

describe("bills", () => {
  it("are recorded by owners and payers, for this workspace's open branches", async () => {
    const yaba = await addBranch(`Yaba ${account}`);
    await addBill({ by: payer, branch: yaba });
    await expect(addBill({ by: a.approverId })).rejects.toThrow(/owner or payer records/);
    await expect(addBill({ by: b.ownerId })).rejects.toThrow(/owner or payer records/);
    await app((tx) => tx.query("update branches set closed_at = now() where id = $1", [yaba]));
    await expect(addBill({ branch: yaba })).rejects.toThrow(/branch is closed/);
  });

  it("have a real amount and a due date near today", async () => {
    await expect(addBill({ minor: 0 })).rejects.toThrow(/check/);
    await expect(addBill({ dueOn: lagosDay(368) })).rejects.toThrow(/within a year/);
    await expect(addBill({ dueOn: lagosDay(-92) })).rejects.toThrow(/within a year/);
    await expect(addBill({ invoice: " - " })).rejects.toThrow(/check/);
  });

  it("refuse the same invoice number twice, however it is written (rule 11)", async () => {
    const first = await addBill({ invoice: "INV-1042" });
    const again = { invoice: "inv 1042", minor: 1, dueOn: lagosDay(60) };
    await expect(addBill(again)).rejects.toThrow(/one_invoice/);
    await addBill({ invoice: "1/11", minor: 2 });
    await addBill({ invoice: "11/1", minor: 3 });
    await expect(addBill({ invoice: "11-1.", minor: 4 })).rejects.toThrow(/one_invoice/);
    await cancel(first);
    await addBill(again);
  });

  it("mark a likely repeat, even when the caller hides it (rule 11)", async () => {
    const first = await addBill({ invoice: "1", dueOn: lagosDay(10) });
    const markOf = async (input: BillInput) =>
      (
        await one<{ repeat_of: string | null }>(
          "select repeat_of from supplier_bills where id = $1",
          [await addBill(input)],
        )
      ).repeat_of;
    expect(await markOf({ dueOn: lagosDay(17) })).toBeNull();
    expect(await markOf({ dueOn: lagosDay(10), minor: 1 })).toBeNull();
    expect(await markOf({ dueOn: lagosDay(4), invoice: "2", repeatOf: null })).toBe(first);
  });

  it("do not mark a bill against a cancelled one", async () => {
    await cancel(await addBill());
    const id = await addBill();
    const row = await one<{ repeat_of: string | null }>(
      "select repeat_of from supplier_bills where id = $1",
      [id],
    );
    expect(row.repeat_of).toBeNull();
  });

  it("are never edited or deleted, and a cancelled one stays cancelled (rule 14)", async () => {
    const id = await addBill();
    await expect(
      db.query("update supplier_bills set amount_minor = 1 where id = $1", [id]),
    ).rejects.toThrow(/never edited/);
    await expect(db.query("delete from supplier_bills where id = $1", [id])).rejects.toThrow(
      /never deleted/,
    );
    await expect(cancel(id, a.approverId)).rejects.toThrow(/owner or payer cancels/);
    await cancel(id, payer);
    await expect(cancel(id)).rejects.toThrow(/does not change/);
  });

  it("are corrected by a new bill that names the cancelled one, once", async () => {
    const old = await addBill();
    await expect(addBill({ replaces: old, minor: 1 })).rejects.toThrow(/names a cancelled bill/);
    await cancel(old);
    await addBill({ replaces: old, minor: 1 });
    await expect(addBill({ replaces: old, minor: 2 })).rejects.toThrow(/unique/);
  });

  it("are recorded once per idempotency key", async () => {
    await addBill({ key: `k-${account}` });
    await expect(addBill({ key: `k-${account}`, minor: 5 })).rejects.toThrow(/unique/);
  });
});

describe("who sees them", () => {
  const TABLES = ["branches", "suppliers", "supplier_terms", "supplier_bills"];
  const count = (actor: Parameters<typeof as>[1], table: string) =>
    as(db, actor, async (tx) => (await tx.query(`select 1 from ${table}`)).rows.length);

  it("members who see the money, and nobody else", async () => {
    await addBranch(`Seen ${account}`);
    await sayYes();
    await addBill();
    for (const t of TABLES) {
      expect(await count({ kind: "member", userId: a.approverId }, t)).toBeGreaterThan(0);
      expect(await count({ kind: "member", userId: developer }, t)).toBe(0);
      expect(await count({ kind: "member", userId: b.ownerId }, t)).toBe(0);
      expect(await count({ kind: "app", workspaceId: b.workspaceId }, t)).toBe(0);
      expect(await count({ kind: "app", workspaceId: null }, t)).toBe(0);
      await expect(count({ kind: "anon" }, t)).rejects.toThrow(/permission denied/);
    }
  });

  it("members can't write directly", async () => {
    await expect(
      as(db, { kind: "member", userId: a.ownerId }, (tx) =>
        tx.query("insert into branches (workspace_id, name, created_by) values ($1, 'X', $2)", [
          a.workspaceId,
          a.ownerId,
        ]),
      ),
    ).rejects.toThrow(/permission denied/);
  });
});
