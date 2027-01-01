/**
 * Migration 0053: the supplier agent, the payments made for bills, regular
 * bills and who answers (ADR 0021). The database holds the rules even if the
 * runner has a bug: rule 12 above all, one bill, one live payment.
 */
import { randomUUID } from "node:crypto";
import type { PGlite, Transaction } from "@electric-sql/pglite";
import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { as, freshDatabase } from "./test-support/pglite";
import { seedWorkspace, type SeededWorkspace } from "./test-support/seed";

let db: PGlite;
let a: SeededWorkspace;
let other: SeededWorkspace;
let payer: string;
let account = 0;
let payee: string;
let supplier: string;
let agent: string;
let mandate: string;

const DAY = 86_400_000;
const lagosDay = (days: number) =>
  new Date(Date.now() + 3_600_000 + days * DAY).toISOString().slice(0, 10);

const app = <T>(fn: (tx: Transaction) => Promise<T>, ws = a) =>
  as(db, { kind: "app", workspaceId: ws.workspaceId }, fn, true);
const insert = (sql: string, params: unknown[], ws = a) =>
  app(async (tx) => (await tx.query<{ id: string }>(sql, params)).rows[0]!.id, ws);
const one = async <T>(sql: string, params: unknown[]) =>
  (await db.query<T>(sql, params)).rows[0] as T;

async function person(role: string) {
  const id = randomUUID();
  await db.query("insert into auth.users (id) values ($1)", [id]);
  await db.query(
    "insert into members (workspace_id, user_id, role, approval_limit_minor) values ($1, $2, $3, $4)",
    [a.workspaceId, id, role, role === "approver" ? 900_000_000 : null],
  );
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

const sayYes = (
  minor: number,
  over: { version?: number; payeeId?: string; name?: string | null } = {},
) =>
  insert(
    `insert into supplier_terms (workspace_id, supplier_id, version, payee_id,
       weekly_allowance_minor, set_by, payee_confirmed_name, payee_signed_in_at)
     values ($1, $2, $3, $4, $5, $6, $7, case when $7::text is null then null else now() end)
     returning id`,
    [
      a.workspaceId,
      supplier,
      over.version ?? 1,
      over.payeeId ?? payee,
      minor,
      a.ownerId,
      over.name ?? null,
    ],
  );

const addBill = (minor: number, over: { dueOn?: string; by?: string; repeatOf?: string } = {}) =>
  insert(
    `insert into supplier_bills (workspace_id, supplier_id, amount_minor, due_on, recorded_by,
       idempotency_key, repeat_of) values ($1, $2, $3, $4, $5, $6, $7) returning id`,
    [
      a.workspaceId,
      supplier,
      minor,
      over.dueOn ?? lagosDay(0),
      over.by ?? payer,
      randomUUID(),
      over.repeatOf ?? null,
    ],
  );

interface PayInput {
  n?: number;
  minor?: number;
  upTo?: number | null;
  payeeId?: string;
  key?: string;
  confirmedBy?: string | null;
}
/** The payment the engine would write for a bill. */
const pay = (bill: string, minor: number, over: PayInput = {}) =>
  insert(
    `insert into spend_intents (workspace_id, agent_id, mandate_id, idempotency_key, request_hash,
       rail, amount_minor, currency, payee_id, task, reason, status, standing_approval_minor,
       payee_confirmed_by)
     values ($1, $2, $3, $4, $5, 'transfer', $6, 'NGN', $7, 'Pay', 'A bill', 'evaluating', $8, $9)
     returning id`,
    [
      a.workspaceId,
      agent,
      mandate,
      over.key ?? `supplier-bill:${bill}:${over.n ?? 1}`,
      "0".repeat(64),
      over.minor ?? minor,
      over.payeeId ?? payee,
      over.upTo === undefined ? minor : over.upTo,
      over.confirmedBy ?? null,
    ],
  );

/** Moves a payment on, by the steps the engine takes. */
const move = async (intent: string, ...statuses: string[]) => {
  for (const s of statuses) {
    await db.query("update spend_intents set status = $2 where id = $1", [intent, s]);
  }
};
const billOf = (id: string) =>
  one<{ status: string; closed_at: Date | null }>(
    "select status, closed_at from supplier_bills where id = $1",
    [id],
  );
const attempts = async (bill: string) =>
  (
    await db.query<{ attempt_no: number; auto: boolean; live: boolean; used: string }>(
      `select attempt_no, auto, live, week_used_minor::text as used from supplier_bill_attempts
       where bill_id = $1 order by attempt_no`,
      [bill],
    )
  ).rows;

beforeAll(async () => {
  db = await freshDatabase();
  other = await seedWorkspace(db, "Other Ltd");
});
beforeEach(async () => {
  a = await seedWorkspace(db, "Iya Eko Kitchens");
  payer = await person("payer");
  payee = await addPayee();
  supplier = await insert(
    "insert into suppliers (workspace_id, payee_id, added_by) values ($1, $2, $3) returning id",
    [a.workspaceId, payee, a.ownerId],
  );
  ({ agent, mandate } = await one<{ agent: string; mandate: string }>(
    `select g.id as agent, m.id as mandate from agents g join mandates m on m.agent_id = g.id
     where g.workspace_id = $1 and g.is_supplier_agent`,
    [a.workspaceId],
  ));
});

describe("the supplier agent", () => {
  it("comes with the first supplier, once, with no key, and only its status changes", async () => {
    const second = await addPayee();
    await insert(
      "insert into suppliers (workspace_id, payee_id, added_by) values ($1, $2, $3) returning id",
      [a.workspaceId, second, a.ownerId],
    );
    expect(
      await one(
        "select count(*)::int as n from agents where workspace_id = $1 and is_supplier_agent",
        [a.workspaceId],
      ),
    ).toEqual({ n: 1 });
    expect(
      await one(
        "select count(*)::int as n from agents where workspace_id = $1 and is_supplier_agent",
        [other.workspaceId],
      ),
    ).toEqual({ n: 0 });
    await expect(
      db.query("update agents set name = 'Mine' where id = $1", [agent]),
    ).rejects.toThrow(/supplier agent does not change/);
    await expect(
      db.query("update agents set is_supplier_agent = true where id = $1", [a.agentId]),
    ).rejects.toThrow(/may change/);
    await db.query("update agents set status = 'paused' where id = $1", [agent]);
  });
});

describe("one bill, one live payment (rule 12)", () => {
  it("refuses a second one while the first is out or settled, whatever its number", async () => {
    await sayYes(15_000_000);
    const bill = await addBill(8_500_000);
    const first = await pay(bill, 8_500_000);
    await expect(pay(bill, 8_500_000, { n: 2 })).rejects.toThrow(/already has a payment out/);
    await move(first, "approved", "funding", "sending", "settled");
    expect(await billOf(bill)).toMatchObject({ status: "paid" });
    await expect(pay(bill, 8_500_000, { n: 2 })).rejects.toThrow(/a paid bill is not paid/);
  });

  it("allows the next one after it ended with no money sent, in order", async () => {
    await sayYes(15_000_000);
    const bill = await addBill(8_500_000);
    await move(await pay(bill, 8_500_000), "approved", "funding", "sending", "failed");
    expect(await billOf(bill)).toMatchObject({ status: "open" });
    await expect(pay(bill, 8_500_000, { n: 3 })).rejects.toThrow(/numbered in order/);
    await pay(bill, 8_500_000, { n: 2 });
    // The failed one gave its place in the week back.
    expect(await attempts(bill)).toEqual([
      { attempt_no: 1, auto: true, live: false, used: "8500000" },
      { attempt_no: 2, auto: true, live: true, used: "8500000" },
    ]);
  });

  it("keeps a payment whose result is unknown, so nothing tries again", async () => {
    await sayYes(15_000_000);
    const bill = await addBill(8_500_000);
    await move(
      await pay(bill, 8_500_000),
      "approved",
      "funding",
      "sending",
      "confirming",
      "needs_attention",
    );
    await expect(pay(bill, 8_500_000, { n: 2 })).rejects.toThrow(/already has a payment out/);
  });

  it("is not cancelled or called paid by anyone while its payment says otherwise", async () => {
    await sayYes(15_000_000);
    const bill = await addBill(8_500_000);
    await pay(bill, 8_500_000);
    await expect(
      db.query(
        "update supplier_bills set status = 'cancelled', cancelled_by = $2, cancelled_at = now() where id = $1",
        [bill, payer],
      ),
    ).rejects.toThrow(/payment out is not cancelled/);
    await expect(
      db.query("update supplier_bills set status = 'paid' where id = $1", [bill]),
    ).rejects.toThrow(/does not say it is paid/);
    await expect(
      app((tx) => tx.query("update supplier_bill_attempts set live = false")),
    ).rejects.toThrow(/permission denied/);
    await expect(
      db.query("delete from supplier_bill_attempts where bill_id = $1", [bill]),
    ).rejects.toThrow(/never deleted/);
  });
});

describe("what it may pay with nobody asked (rule 7)", () => {
  it("only inside the week's allowance, counting what it already paid", async () => {
    await sayYes(15_000_000);
    await pay(await addBill(8_500_000), 8_500_000);
    const second = await addBill(7_000_000);
    await expect(pay(second, 7_000_000)).rejects.toThrow(/needs a person's yes/);
    // The same payment, asking, is fine; it uses none of the week.
    await move(await pay(second, 7_000_000, { upTo: 6_500_000 }), "awaiting_approval");
    await pay(await addBill(6_500_000), 6_500_000);
  });

  it("never before the due date, for a repeat, or above the two-person line", async () => {
    await sayYes(900_000_000);
    const early = await addBill(100_000, { dueOn: lagosDay(1) });
    const repeat = await addBill(100_000, { repeatOf: early });
    const big = await addBill(500_000_100);
    for (const [bill, minor] of [
      [early, 100_000],
      [repeat, 100_000],
      [big, 500_000_100],
    ] as const) {
      await expect(pay(bill, minor)).rejects.toThrow(/needs a person's yes/);
      await pay(bill, minor, { upTo: 0 });
    }
  });

  it("only a recorded bill, in full, to the account an owner said yes to", async () => {
    const bill = await addBill(8_500_000);
    await expect(pay(bill, 8_500_000, { upTo: 0 })).rejects.toThrow(/no owner said yes/);
    await sayYes(15_000_000);
    await expect(pay(bill, 8_500_000, { minor: 8_400_000 })).rejects.toThrow(/paid in full/);
    await expect(pay(bill, 8_500_000, { payeeId: a.payeeId })).rejects.toThrow(/no owner said yes/);
    await expect(pay(bill, 8_500_000, { upTo: null })).rejects.toThrow(/only pays bills/);
    await expect(pay(bill, 8_500_000, { key: "anything" })).rejects.toThrow(/only pays a recorded/);
    await expect(pay(randomUUID(), 8_500_000)).rejects.toThrow(/only pays a recorded/);
    await app((tx) =>
      tx.query("update suppliers set stopped_by = $2, stopped_at = now() where id = $1", [
        supplier,
        a.ownerId,
      ]),
    );
    await expect(pay(bill, 8_500_000)).rejects.toThrow(/no owner said yes/);
  });

  it("takes a confirmed payee only from the yes that confirmed it", async () => {
    const bill = await addBill(8_500_000);
    await expect(sayYes(15_000_000, { name: "SOMEONE ELSE" })).rejects.toThrow(
      /can't be confirmed/,
    );
    await sayYes(15_000_000);
    await expect(pay(bill, 8_500_000, { confirmedBy: a.ownerId })).rejects.toThrow(
      /nobody confirmed/,
    );
    await sayYes(15_000_000, { version: 2, name: "NKECHI FOODS LTD" });
    await pay(bill, 8_500_000, { confirmedBy: a.ownerId });
  });
});

describe("who answers a bill they recorded (question 1)", () => {
  const answer = (intent: string, user: string, step = 1, what = "approve") =>
    app((tx) =>
      tx.query(
        `insert into approvals (workspace_id, intent_id, user_id, step, answer, signed_in_at)
         values ($1, $2, $3, $4, $5, now())`,
        [a.workspaceId, intent, user, step, what],
      ),
    );
  const held = async (minor: number, by: string) => {
    const id = await pay(await addBill(minor, { by }), minor, { upTo: 0 });
    await move(id, "awaiting_approval");
    return id;
  };

  it("an owner may up to the two-person line, and nobody above it", async () => {
    await sayYes(0);
    await answer(await held(500_000_000, a.ownerId), a.ownerId);
    await expect(answer(await held(500_000_100, a.ownerId), a.ownerId)).rejects.toThrow(
      /bill they recorded/,
    );
  });

  it("an approver who recorded it never may; and nobody approves for a stopped supplier", async () => {
    await sayYes(0);
    const theirs = await held(100_000, payer);
    await db.query(
      "update members set role = 'approver', approval_limit_minor = 900000000 where user_id = $1",
      [payer],
    );
    await expect(answer(theirs, payer)).rejects.toThrow(/bill they recorded/);
    await app((tx) =>
      tx.query("update suppliers set stopped_by = $2, stopped_at = now() where id = $1", [
        supplier,
        a.ownerId,
      ]),
    );
    await expect(answer(theirs, a.approverId)).rejects.toThrow(/supplier is stopped/);
    await answer(theirs, a.approverId, 1, "decline");
  });
});

describe("when the runner looks", () => {
  const next = () =>
    one<{ next: Date | null; lease: Date | null }>(
      "select next_run_at as next, lease_until as lease from supplier_runner where workspace_id = $1",
      [a.workspaceId],
    );
  const claim = async (ms = 60_000) =>
    (
      await app((tx) =>
        tx.query<{ workspace_id: string; seen_next_run_at: Date }>(
          "select * from app.claim_suppliers(25, $1, now()) where workspace_id = $2",
          [ms, a.workspaceId],
        ),
      )
    ).rows[0];
  const release = (at: string | null, seen: Date) =>
    app((tx) => tx.query("select app.release_suppliers($1, $2)", [at, seen]));

  it("one at a time, and a wake while it works is not lost", async () => {
    const mine = await claim();
    expect(mine).toBeDefined();
    expect(await claim()).toBeUndefined();
    await sayYes(100); // Someone changes something meanwhile.
    await release(null, mine!.seen_next_run_at);
    expect((await next()).next).not.toBeNull();

    const again = await claim();
    await release(null, again!.seen_next_run_at);
    expect(await next()).toEqual({ next: null, lease: null });
    expect(await claim()).toBeUndefined();
  });

  it("picks a crashed run up again when its lease ends", async () => {
    await claim(1);
    await new Promise((r) => setTimeout(r, 10));
    expect(await claim()).toBeDefined();
  });

  it("a run that outlived its lease doesn't let go of the next one's", async () => {
    const slow = await claim(1);
    await new Promise((r) => setTimeout(r, 10));
    const now = await claim();
    await release(null, slow!.seen_next_run_at);
    expect(await claim()).toBeUndefined();
    expect((await next()).lease).not.toBeNull();
    await release(null, now!.seen_next_run_at);
    expect((await next()).lease).toBeNull();
  });

  it("another workspace can't touch it", async () => {
    await expect(app((tx) => tx.query("select * from supplier_runner"), other)).rejects.toThrow(
      /permission denied/,
    );
    await sayYes(100);
    const bill = await addBill(100);
    await pay(bill, 100);
    const seen = await app((tx) => tx.query("select * from supplier_bill_attempts"), other);
    expect(seen.rows).toEqual([]);
    await expect(
      app(
        (tx) => tx.query("select app.notify_supplier($1, null, 'x', 'y', false)", [supplier]),
        other,
      ),
    ).rejects.toThrow(/not a supplier of this workspace/);
  });
});

describe("regular bills (rule 13)", () => {
  const regular = (over: { by?: string; firstDue?: string } = {}) =>
    insert(
      `insert into supplier_regulars (workspace_id, supplier_id, amount_minor, every, first_due,
         set_by, idempotency_key) values ($1, $2, 100000, 'week', $3, $4, $5) returning id`,
      [a.workspaceId, supplier, over.firstDue ?? lagosDay(2), over.by ?? payer, randomUUID()],
    );

  it("are set up by owners and payers, never edited, and make one bill a date", async () => {
    await expect(regular({ by: a.approverId })).rejects.toThrow(/only an owner or payer/);
    await expect(regular({ firstDue: lagosDay(-1) })).rejects.toThrow(/first due today/);
    const id = await regular();
    await expect(
      db.query("update supplier_regulars set amount_minor = 5 where id = $1", [id]),
    ).rejects.toThrow(/never edited/);
    await expect(db.query("delete from supplier_regulars where id = $1", [id])).rejects.toThrow(
      /never deleted/,
    );
    const make = () =>
      insert(
        `insert into supplier_bills (workspace_id, supplier_id, amount_minor, due_on, recorded_by,
           idempotency_key, regular_id) values ($1, $2, 100000, $3, $4, $5, $6) returning id`,
        [a.workspaceId, supplier, lagosDay(2), payer, randomUUID(), id],
      );
    await make();
    await expect(make()).rejects.toThrow(/supplier_bills_one_per_regular/);
    await db.query(
      "update supplier_regulars set stopped_by = $2, stopped_at = now() where id = $1",
      [id, a.ownerId],
    );
    await expect(
      db.query("update supplier_regulars set done_through = $2 where id = $1", [id, lagosDay(9)]),
    ).rejects.toThrow(/stays stopped/);
  });
});
