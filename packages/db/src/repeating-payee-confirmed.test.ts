/**
 * Migration 0052: the owner's yes to the bank's name for a new payee, which
 * spares a repeating payment the payee's wait (unit 68, rule 2).
 */
import { randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import { beforeAll, describe, expect, it } from "vitest";
import { freshDatabase } from "./test-support/pglite";
import { seedWorkspace, type SeededWorkspace } from "./test-support/seed";

const BANK_NAME = "EMEKA OKONKWO"; // the seeded payee's

let db: PGlite;
let a: SeededWorkspace;
let desk: { agent_id: string; mandate_id: string };

async function repeating(): Promise<string> {
  const id = randomUUID();
  await db.query(
    `insert into repeating_payments (id, workspace_id, label, status, created_by)
     values ($1, $2, 'Rent', 'active', $3)`,
    [id, a.workspaceId, a.ownerId],
  );
  return id;
}

async function terms(
  repeatingId: string,
  confirm: { name: string; by: string } | null,
  payeeId = a.payeeId,
): Promise<string> {
  const id = randomUUID();
  await db.query(
    `insert into repeating_payment_terms (id, workspace_id, repeating_id, version, rail, payee_id,
       currency, amount_kind, amount_minor, every, starts_on, ends, state, proposed_by,
       payee_confirmed_name, payee_confirmed_by, payee_signed_in_at)
     values ($1, $2, $3, 1, 'transfer', $4, 'NGN', 'fixed', 15000000, 'month', '2027-01-31',
       'never', 'approved', $5, $6, $7, case when $7::uuid is null then null else now() end)`,
    [
      id,
      a.workspaceId,
      repeatingId,
      payeeId,
      a.ownerId,
      confirm?.name ?? null,
      confirm?.by ?? null,
    ],
  );
  return id;
}

const openDate = (repeatingId: string, termsId: string) =>
  db.query(
    `insert into repeating_payment_runs (workspace_id, repeating_id, terms_id, due_on, state)
     values ($1, $2, $3, '2027-01-31', 'upcoming')`,
    [a.workspaceId, repeatingId, termsId],
  );

const pay = (key: string, standing: number | null = 15_000_000) =>
  db.query(
    `insert into spend_intents (workspace_id, agent_id, mandate_id, idempotency_key, request_hash,
       rail, amount_minor, currency, payee_id, task, reason, prepared_by, standing_approval_minor,
       payee_confirmed_by)
     values ($1, $2, $3, $4, $5, 'transfer', 15000000, 'NGN', $6, 'Rent', 'Repeating', $7, $8, $7)`,
    [
      a.workspaceId,
      desk.agent_id,
      desk.mandate_id,
      key,
      "0".repeat(64),
      a.payeeId,
      a.ownerId,
      standing,
    ],
  );

beforeAll(async () => {
  db = await freshDatabase();
  a = await seedWorkspace(db, "Confirm A");
  desk = (
    await db.query<{ agent_id: string; mandate_id: string }>(
      `select g.id as agent_id, m.id as mandate_id from agents g
       join mandates m on m.agent_id = g.id and m.currency = 'NGN'
       where g.workspace_id = $1 and g.is_desk`,
      [a.workspaceId],
    )
  ).rows[0]!;
});

describe("the owner's yes to the bank's name", () => {
  it("is for the name the bank gave, by the owner setting it up", async () => {
    const id = await repeating();
    await expect(terms(id, { name: "SOMEONE ELSE", by: a.ownerId })).rejects.toThrow(
      /can't be confirmed under that name/,
    );
    await expect(terms(id, { name: BANK_NAME, by: a.approverId })).rejects.toThrow(
      /the owner who sets it up/,
    );
    await terms(id, { name: BANK_NAME, by: a.ownerId });
  });

  it("is never for bank details that replaced another payee's", async () => {
    const changed = randomUUID();
    const old = randomUUID();
    for (const [id, account, replaces] of [
      [old, "0999999991", null],
      [changed, "0999999992", old],
    ]) {
      await db.query(
        `insert into payees (id, workspace_id, kind, label, bank_code, account_number,
           verified_name, added_by, replaces_payee_id)
         values ($1, $2, 'bank_account', 'Landlord', '058', $3, 'LAND LORD', $4, $5)`,
        [id, a.workspaceId, account, a.ownerId, replaces],
      );
    }
    await expect(
      terms(await repeating(), { name: "LAND LORD", by: a.ownerId }, changed),
    ).rejects.toThrow(/can't be confirmed/);
  });
});

describe("a payment that says its payee was confirmed", () => {
  it("pays a date of the terms that were confirmed, and nothing else", async () => {
    const yes = await repeating();
    await openDate(yes, await terms(yes, { name: BANK_NAME, by: a.ownerId }));
    const no = await repeating();
    await openDate(no, await terms(no, null));

    await expect(pay(`repeating:${no}:2027-01-31:1`)).rejects.toThrow(/nobody confirmed/);
    await expect(pay(`repeating:${yes}:2027-02-28:1`)).rejects.toThrow(/nobody confirmed/);
    await expect(pay(randomUUID())).rejects.toThrow(/nobody confirmed/);
    await expect(pay(`repeating:${yes}:2027-01-31:1`, null)).rejects.toThrow(
      /spend_intents_payee_confirmed/,
    );
    await pay(`repeating:${yes}:2027-01-31:2`);
  });
});
