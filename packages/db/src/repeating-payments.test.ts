/**
 * Migration 0042: repeating payments (the 15 rules Michael approved on
 * 18 December).
 */
import { randomUUID } from "node:crypto";
import type { PGlite, Transaction } from "@electric-sql/pglite";
import { beforeAll, describe, expect, it } from "vitest";
import { as, freshDatabase } from "./test-support/pglite";
import { seedWorkspace, type SeededWorkspace } from "./test-support/seed";

let db: PGlite;
let a: SeededWorkspace;
let b: SeededWorkspace;
let developer: string;
let payer: string;
let secondOwner: string;
let billerId: string;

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

const app = <T>(ws: SeededWorkspace, fn: (tx: Transaction) => Promise<T>) =>
  as(db, { kind: "app", workspaceId: ws.workspaceId }, (tx) => fn(tx), true);

async function repeating(ws: SeededWorkspace, by: string, status = "awaiting_approval") {
  return app(ws, async (tx) => {
    const r = await tx.query<{ id: string }>(
      `insert into repeating_payments (workspace_id, label, status, created_by)
       values ($1, 'Rent', $2, $3) returning id`,
      [ws.workspaceId, status, by],
    );
    return r.rows[0]!.id;
  });
}

interface TermsInput {
  rail?: string;
  payeeId?: string;
  amountKind?: string;
  amount?: number;
  ceiling?: number | null;
  ends?: string;
  endsOn?: string | null;
  endCount?: number | null;
  state?: string;
  version?: number;
  by?: string;
  currency?: string;
}

async function terms(ws: SeededWorkspace, repeatingId: string, t: TermsInput = {}) {
  return app(ws, async (tx) => {
    const r = await tx.query<{ id: string }>(
      `insert into repeating_payment_terms (workspace_id, repeating_id, version, rail, payee_id,
         currency, amount_kind, amount_minor, ceiling_minor, every, starts_on, ends, ends_on,
         end_count, state, proposed_by)
       values ($1, $2, $3, $4, $5, $6, $7, $8, $9, 'month', '2027-01-31', $10, $11, $12, $13, $14)
       returning id`,
      [
        ws.workspaceId,
        repeatingId,
        t.version ?? 1,
        t.rail ?? "transfer",
        t.payeeId ?? ws.payeeId,
        t.currency ?? "NGN",
        t.amountKind ?? "fixed",
        t.amount ?? 15_000_000,
        t.ceiling ?? null,
        t.ends ?? "never",
        t.endsOn ?? null,
        t.endCount ?? null,
        t.state ?? "awaiting_approval",
        t.by ?? ws.ownerId,
      ],
    );
    return r.rows[0]!.id;
  });
}

const answer = (ws: SeededWorkspace, termsId: string, userId: string, step = 1) =>
  app(ws, (tx) =>
    tx.query(
      `insert into repeating_payment_answers (workspace_id, terms_id, user_id, step, answer)
       values ($1, $2, $3, $4, 'approve')`,
      [ws.workspaceId, termsId, userId, step],
    ),
  );

beforeAll(async () => {
  db = await freshDatabase();
  a = await seedWorkspace(db, "Repeating A");
  b = await seedWorkspace(db, "Repeating B");
  developer = await person(a, "developer");
  payer = await person(a, "payer");
  secondOwner = await person(a, "owner");
  billerId = randomUUID();
  await db.query(
    `insert into payees (id, workspace_id, kind, label, biller_id, customer_ref, added_by, active_from)
     values ($1, $2, 'biller', 'Electricity', 'ikedc', '45012345678', $3, now())`,
    [billerId, a.workspaceId, a.ownerId],
  );
});

describe("setting up a repeating payment", () => {
  it("is for owners only (rule 12)", async () => {
    await repeating(a, a.ownerId);
    await expect(repeating(a, a.approverId)).rejects.toThrow(/only an owner/);
    await expect(repeating(a, payer)).rejects.toThrow(/only an owner/);
    await expect(repeating(a, b.ownerId)).rejects.toThrow(/only an owner/);
  });

  it("starts waiting for approval, or active when the owner's own line covers it", async () => {
    await repeating(a, a.ownerId, "active");
    await expect(repeating(a, a.ownerId, "paused")).rejects.toThrow(/starts awaiting/);
  });

  it("takes a fixed transfer to a bank account and an up-to bill to a biller (rules 1, 5)", async () => {
    const r = await repeating(a, a.ownerId);
    await terms(a, r);
    const bill = await repeating(a, a.ownerId);
    await terms(a, bill, {
      rail: "bill",
      payeeId: billerId,
      amountKind: "up_to",
      amount: 1_500_000,
      ceiling: 2_000_000,
    });
  });

  it("refuses a rail that doesn't fit the payee", async () => {
    const r = await repeating(a, a.ownerId);
    await expect(terms(a, r, { rail: "bill" })).rejects.toThrow(/bill repeats to a biller/);
    await expect(terms(a, r, { payeeId: billerId })).rejects.toThrow(/transfer repeats to a bank/);
  });

  it.each<[string, TermsInput]>([
    ["a transfer that varies", { amountKind: "up_to", ceiling: 20_000_000 }],
    ["an up-to bill with no ceiling", { rail: "bill", amountKind: "up_to" }],
    [
      "a ceiling below the usual amount",
      { rail: "bill", amountKind: "up_to", amount: 10, ceiling: 5 },
    ],
    ["dollars (rule 13)", { currency: "USD" }],
    ["an end date before the start", { ends: "on_date", endsOn: "2027-01-01" }],
    ["a count with no end of that kind", { endCount: 3 }],
    ["zero", { amount: 0 }],
  ])("refuses %s", async (_, t) => {
    const r = await repeating(a, a.ownerId);
    const input = t.rail === "bill" ? { payeeId: billerId, ...t } : t;
    await expect(terms(a, r, input)).rejects.toThrow();
  });
});

describe("terms", () => {
  it("are never edited: a change is a new version (rule 3)", async () => {
    const r = await repeating(a, a.ownerId);
    const t = await terms(a, r);
    await expect(
      app(a, (tx) =>
        tx.query("update repeating_payment_terms set amount_minor = 1 where id = $1", [t]),
      ),
    ).rejects.toThrow(/never edited/);
    await expect(
      app(a, (tx) => tx.query("delete from repeating_payment_terms where id = $1", [t])),
    ).rejects.toThrow();
  });

  it("wait one version at a time and run one version at a time", async () => {
    const r = await repeating(a, a.ownerId);
    const v1 = await terms(a, r);
    await expect(terms(a, r, { version: 2 })).rejects.toThrow(/repeating_terms_one_waiting/);
    await app(a, (tx) =>
      tx.query("update repeating_payment_terms set state = 'approved' where id = $1", [v1]),
    );
    const v2 = await terms(a, r, { version: 2, amount: 16_000_000 });
    await expect(
      app(a, (tx) =>
        tx.query("update repeating_payment_terms set state = 'approved' where id = $1", [v2]),
      ),
    ).rejects.toThrow(/repeating_terms_one_approved/);
    await app(a, async (tx) => {
      await tx.query("update repeating_payment_terms set state = 'replaced' where id = $1", [v1]);
      await tx.query("update repeating_payment_terms set state = 'approved' where id = $1", [v2]);
    });
    await expect(
      app(a, (tx) =>
        tx.query("update repeating_payment_terms set state = 'awaiting_approval' where id = $1", [
          v1,
        ]),
      ),
    ).rejects.toThrow(/cannot go from replaced/);
  });
});

describe("answers", () => {
  it("come from an owner or approver who didn't set it up", async () => {
    const r = await repeating(a, a.ownerId);
    const t = await terms(a, r, { amount: 90_000_000 });
    await expect(answer(a, t, a.ownerId)).rejects.toThrow(/set it up cannot approve/);
    await expect(answer(a, t, payer)).rejects.toThrow(/owner or approver/);
    await expect(answer(a, t, developer)).rejects.toThrow(/owner or approver/);
    await answer(a, t, secondOwner, 1);
    await answer(a, t, a.approverId, 2);
    await expect(answer(a, t, a.approverId, 2)).rejects.toThrow();
  });

  it("are refused once the terms are decided, and never change", async () => {
    const r = await repeating(a, a.ownerId);
    const t = await terms(a, r);
    await answer(a, t, a.approverId);
    await app(a, (tx) =>
      tx.query("update repeating_payment_terms set state = 'declined' where id = $1", [t]),
    );
    await expect(answer(a, t, secondOwner, 2)).rejects.toThrow(/not waiting/);
    // The API has no delete grant, and the table refuses it even to the owner role.
    await expect(
      app(a, (tx) => tx.query("delete from repeating_payment_answers where terms_id = $1", [t])),
    ).rejects.toThrow(/permission denied/);
    await expect(
      db.query("delete from repeating_payment_answers where terms_id = $1", [t]),
    ).rejects.toThrow(/append-only/);
  });
});

describe("status", () => {
  const move = (id: string, status: string, reason: string | null = null) =>
    app(a, (tx) =>
      tx.query("update repeating_payments set status = $2, pause_reason = $3 where id = $1", [
        id,
        status,
        reason,
      ]),
    );

  it("moves along the allowed paths and stamps the end (rule 11)", async () => {
    const r = await repeating(a, a.ownerId, "active");
    await move(r, "paused", "person");
    await move(r, "active");
    await move(r, "stopped");
    const row = await db.query<{ ended_at: Date | null }>(
      "select ended_at from repeating_payments where id = $1",
      [r],
    );
    expect(row.rows[0]?.ended_at).not.toBeNull();
    await expect(move(r, "active")).rejects.toThrow(/stopped repeating payment does not change/);
  });

  it("needs a reason for every pause and none otherwise", async () => {
    const r = await repeating(a, a.ownerId, "active");
    await expect(move(r, "paused")).rejects.toThrow();
    await expect(move(r, "active", "person")).rejects.toThrow();
  });

  it("lets a pause switch to a bank change, never back (rule 10)", async () => {
    const r = await repeating(a, a.ownerId, "active");
    await move(r, "paused", "person");
    await move(r, "paused", "bank_change");
    await expect(move(r, "paused", "person")).rejects.toThrow(/only switch to a bank change/);
  });

  it("can't skip approval or come back from a decline", async () => {
    const r = await repeating(a, a.ownerId);
    await expect(move(r, "paused", "person")).rejects.toThrow(/cannot go from awaiting_approval/);
    await move(r, "declined");
    await expect(move(r, "active")).rejects.toThrow(/does not change/);
  });

  it("keeps its counters honest and is never deleted", async () => {
    const r = await repeating(a, a.ownerId, "active");
    await app(a, (tx) =>
      tx.query("update repeating_payments set paid_count = 2, failures_in_row = 3 where id = $1", [
        r,
      ]),
    );
    await expect(
      app(a, (tx) => tx.query("update repeating_payments set paid_count = 1 where id = $1", [r])),
    ).rejects.toThrow(/never go down/);
    await expect(
      app(a, (tx) =>
        tx.query("update repeating_payments set failures_in_row = 4 where id = $1", [r]),
      ),
    ).rejects.toThrow();
    await expect(
      app(a, (tx) => tx.query("delete from repeating_payments where id = $1", [r])),
    ).rejects.toThrow(/permission denied/);
    await expect(db.query("delete from repeating_payments where id = $1", [r])).rejects.toThrow(
      /never deleted/,
    );
  });
});

describe("a date's amount", () => {
  it("is set by an owner or approver and kept as history", async () => {
    const r = await repeating(a, a.ownerId, "active");
    const set = (by: string) =>
      app(a, (tx) =>
        tx.query(
          `insert into repeating_payment_date_amounts (workspace_id, repeating_id, due_on, amount_minor, set_by)
           values ($1, $2, '2027-02-28', 1800000, $3)`,
          [a.workspaceId, r, by],
        ),
      );
    await set(a.ownerId);
    await set(a.approverId);
    await expect(set(payer)).rejects.toThrow(/owner or approver/);
    await expect(
      db.query(
        "update repeating_payment_date_amounts set amount_minor = 1 where repeating_id = $1",
        [r],
      ),
    ).rejects.toThrow(/append-only/);
  });
});

describe("who sees them", () => {
  it("stay inside their workspace for the API", async () => {
    const other = await repeating(b, b.ownerId);
    await terms(b, other);
    const seen = await app(
      a,
      async (tx) =>
        (await tx.query<{ workspace_id: string }>("select workspace_id from repeating_payments"))
          .rows,
    );
    expect(seen.length).toBeGreaterThan(0);
    expect(seen.every((row) => row.workspace_id === a.workspaceId)).toBe(true);
  });

  it("are readable by members who see the money, not developers", async () => {
    const rows = (userId: string, table: string) =>
      as(
        db,
        { kind: "member", userId },
        async (tx) =>
          (await tx.query<{ workspace_id: string }>(`select workspace_id from ${table}`)).rows,
        true,
      );
    for (const table of [
      "repeating_payments",
      "repeating_payment_terms",
      "repeating_payment_answers",
    ]) {
      const forPayer = await rows(payer, table);
      expect(forPayer.length).toBeGreaterThan(0);
      expect(forPayer.every((r) => r.workspace_id === a.workspaceId)).toBe(true);
      expect(await rows(developer, table)).toEqual([]);
    }
  });

  it("can't be written by a signed-in member directly", async () => {
    await expect(
      as(
        db,
        { kind: "member", userId: a.ownerId },
        (tx) =>
          tx.query(
            `insert into repeating_payments (workspace_id, label, created_by) values ($1, 'x', $2)`,
            [a.workspaceId, a.ownerId],
          ),
        true,
      ),
    ).rejects.toThrow(/permission denied/);
  });
});
