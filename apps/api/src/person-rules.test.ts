/**
 * Rule 13's facts as the Postgres store reads them (ADR 0016, migration
 * 0022): the newest ladder, the mandate's night flag, whether a payee is
 * known and when its bank details changed.
 */
import { postgresIntentStore } from "@ase/adapters";
import { freshDatabase, seedWorkspace, type SeededWorkspace } from "@ase/db/test-support";
import { MandateId, PayeeId, WorkspaceId } from "@ase/domain";
import type { PGlite } from "@electric-sql/pglite";
import { randomUUID } from "node:crypto";
import { beforeAll, describe, expect, it } from "vitest";
import { pgliteDatabase } from "./test-support/pglite-database.js";

let db: PGlite;
let a: SeededWorkspace;

const facts = (mandateId: string | null, payeeId: string | null, ws: SeededWorkspace = a) =>
  postgresIntentStore(pgliteDatabase(db)).inWorkspace(WorkspaceId(ws.workspaceId), (tx) =>
    tx.personRuleFacts(
      mandateId === null ? null : MandateId(mandateId),
      payeeId === null ? null : PayeeId(payeeId),
    ),
  );

beforeAll(async () => {
  db = await freshDatabase();
  a = await seedWorkspace(db, "a");
});

describe("rule 13 facts on Postgres", () => {
  it("reads the first ladder, a payee nobody has paid yet, and night payments allowed", async () => {
    expect(await facts(a.ngnMandateId, a.payeeId)).toEqual({
      payeeHasSettled: false,
      bankChangedAt: null,
      bankChangeHoldHours: 24,
      nightStarts: "22:00",
      nightEnds: "06:00",
      timezone: "Africa/Lagos",
      allowNight: true,
    });
  });

  it("has no payee to know for a card, and no night flag without a mandate", async () => {
    const out = await facts(null, null);
    expect(out.payeeHasSettled).toBeNull();
    expect(out.allowNight).toBe(false);
    expect((await facts(randomUUID(), null)).allowNight).toBe(false);
  });

  it("knows a payee once a payment to it settled", async () => {
    const b = await seedWorkspace(db, "b");
    await db.query(
      `insert into spend_intents (workspace_id, agent_id, mandate_id, idempotency_key,
         request_hash, rail, amount_minor, currency, payee_id, task, reason, status)
       values ($1, $2, $3, 'settled-once', $4, 'transfer', 350000, 'NGN', $5, 'Pay', 'Done',
         'settled')`,
      [b.workspaceId, b.agentId, b.ngnMandateId, "0".repeat(64), b.payeeId],
    );
    expect((await facts(b.ngnMandateId, b.payeeId, b)).payeeHasSettled).toBe(true);
    // Another workspace's settled payment says nothing about this one's payee.
    expect((await facts(a.ngnMandateId, a.payeeId)).payeeHasSettled).toBe(false);
  });

  it("dates a bank change from the payee that replaced the old one", async () => {
    const c = await seedWorkspace(db, "c");
    const next = randomUUID();
    await db.query(
      `insert into payees (id, workspace_id, kind, label, tags, bank_code, account_number,
         verified_name, added_by, active_from, replaces_payee_id)
       values ($1, $2, 'bank_account', 'Rider: Emeka O.', '{riders}', '044', '9876543210',
         'EMEKA OKONKWO', $3, now(), $4)`,
      [next, c.workspaceId, c.ownerId, c.payeeId],
    );
    const created = await db.query<{ ms: string }>(
      "select floor(extract(epoch from created_at) * 1000)::bigint::text as ms from payees where id = $1",
      [next],
    );
    const out = await facts(c.ngnMandateId, next, c);
    expect(out.bankChangedAt).toBe(Number(created.rows[0]?.ms));
    expect(out.payeeHasSettled).toBe(false);
  });

  it("follows the newest ladder and a mandate that asks at night", async () => {
    const d = await seedWorkspace(db, "d");
    await db.query(
      `insert into approval_ladders (workspace_id, version, night_starts, night_ends, timezone,
         bank_change_hold_hours, created_by)
       values ($1, 2, '23:30', '05:15', 'UTC', 48, $2)`,
      [d.workspaceId, d.ownerId],
    );
    const night = randomUUID();
    await db.query(
      `insert into mandates (id, workspace_id, agent_id, version, purpose, currency, period,
         budget_minor, single_cap_minor, approval_threshold_minor, payee_rules,
         max_requests_per_hour, active_from, allow_night)
       values ($1, $2, $3, 3, 'Fuel', 'NGN', 'week', 20000000, 500000, 400000,
         '{"transfer": {"payeeIds": [], "tags": ["riders"]}}', 60, now(), false)`,
      [night, d.workspaceId, d.agentId],
    );
    expect(await facts(night, d.payeeId, d)).toMatchObject({
      nightStarts: "23:30",
      nightEnds: "05:15",
      timezone: "UTC",
      bankChangeHoldHours: 48,
      allowNight: false,
    });
  });
});
