/**
 * Migration 0048: an owner's yes past a limit, for one repeating payment
 * date (unit 61), bound to one amount since 0052 (unit 68).
 */
import { randomUUID } from "node:crypto";
import type { PGlite, Transaction } from "@electric-sql/pglite";
import { beforeAll, describe, expect, it } from "vitest";
import { as, freshDatabase } from "./test-support/pglite";
import { seedWorkspace, type SeededWorkspace } from "./test-support/seed";

let db: PGlite;
let a: SeededWorkspace;
let b: SeededWorkspace;
let deskId: string;
let deskMandateId: string;

const app = <T>(ws: SeededWorkspace, fn: (tx: Transaction) => Promise<T>) =>
  as(db, { kind: "app", workspaceId: ws.workspaceId }, (tx) => fn(tx), true);

const hash = (n: number) => n.toString(16).padStart(64, "0");

/** An active repeating payment with approved terms and one open date. */
async function openDate(ws: SeededWorkspace, limits: string[] | null) {
  return app(ws, async (tx) => {
    const r = await tx.query<{ id: string }>(
      `insert into repeating_payments (workspace_id, label, status, created_by)
       values ($1, 'Rent', 'active', $2) returning id`,
      [ws.workspaceId, ws.ownerId],
    );
    const repeatingId = r.rows[0]!.id;
    const t = await tx.query<{ id: string }>(
      `insert into repeating_payment_terms (workspace_id, repeating_id, version, rail, payee_id,
         currency, amount_kind, amount_minor, every, starts_on, ends, state, proposed_by)
       values ($1, $2, 1, 'transfer', $3, 'NGN', 'fixed', 15000000, 'month', '2027-01-31',
         'never', 'approved', $4)
       returning id`,
      [ws.workspaceId, repeatingId, ws.payeeId, ws.ownerId],
    );
    const run = await tx.query<{ id: string }>(
      `insert into repeating_payment_runs (workspace_id, repeating_id, terms_id, due_on, state,
         limits_stopping)
       values ($1, $2, $3, '2027-01-31', 'upcoming', $4) returning id`,
      [ws.workspaceId, repeatingId, t.rows[0]!.id, limits],
    );
    return { repeatingId, runId: run.rows[0]!.id };
  });
}

const pass = (ws: SeededWorkspace, userId: string, runId: string) =>
  app(ws, (tx) =>
    tx.query<{ passed: string[] }>("select app.pass_repeating_date($1, $2) as passed", [
      userId,
      runId,
    ]),
  );

async function deskIntent(
  ws: SeededWorkspace,
  limits: string[] | null,
  by: string | null,
  key: string = randomUUID(),
) {
  await db.query(
    `insert into spend_intents (id, workspace_id, agent_id, mandate_id, idempotency_key,
       request_hash, rail, amount_minor, currency, payee_id, task, reason, prepared_by,
       standing_approval_minor, owner_pass_limits, owner_pass_by)
     values ($1, $2, $3, $4, $5, $6, 'transfer', 15000000, 'NGN', $7, 'Rent', 'Repeating',
       $8, 15000000, $9, $10)`,
    [
      randomUUID(),
      ws.workspaceId,
      deskId,
      deskMandateId,
      key,
      hash(48),
      ws.payeeId,
      ws.ownerId,
      limits,
      by,
    ],
  );
}

beforeAll(async () => {
  db = await freshDatabase();
  a = await seedWorkspace(db, "Pass A");
  b = await seedWorkspace(db, "Pass B");
  const rows = await db.query<{ agent_id: string; mandate_id: string }>(
    `select a.id as agent_id, m.id as mandate_id from agents a
     join mandates m on m.agent_id = a.id and m.currency = 'NGN'
     where a.workspace_id = $1 and a.is_desk`,
    [a.workspaceId],
  );
  deskId = rows.rows[0]!.agent_id;
  deskMandateId = rows.rows[0]!.mandate_id;
});

describe("an owner's yes past a limit", () => {
  it("covers the limits that stop the date, and wakes the runner", async () => {
    const { repeatingId, runId } = await openDate(a, ["period_budget", "single_payment_cap"]);
    await db.query("update repeating_payments set next_run_at = null where id = $1", [repeatingId]);
    const out = await pass(a, a.ownerId, runId);
    expect(out.rows[0]!.passed).toEqual(["period_budget", "single_payment_cap"]);
    const run = await db.query<{ pass_limits: string[]; pass_by: string }>(
      "select pass_limits, pass_by from repeating_payment_runs where id = $1",
      [runId],
    );
    expect(run.rows[0]).toEqual({
      pass_limits: ["period_budget", "single_payment_cap"],
      pass_by: a.ownerId,
    });
    const wake = await db.query<{ next_run_at: Date | null }>(
      "select next_run_at from repeating_payments where id = $1",
      [repeatingId],
    );
    expect(wake.rows[0]!.next_run_at).not.toBeNull();
  });

  it("is an owner's alone", async () => {
    const { runId } = await openDate(a, ["velocity"]);
    await expect(pass(a, a.approverId, runId)).rejects.toThrow(/only an owner/);
  });

  it("needs a limit that stops the date", async () => {
    const { runId } = await openDate(a, null);
    await expect(pass(a, a.ownerId, runId)).rejects.toThrow(/no limit stops this date/);
  });

  it("is only for a date not yet paid", async () => {
    const { runId } = await openDate(a, ["time_window"]);
    await db.query("update repeating_payment_runs set state = 'declined' where id = $1", [runId]);
    await expect(pass(a, a.ownerId, runId)).rejects.toThrow(/this date is declined/);
  });

  it("never reaches another workspace's date", async () => {
    const { runId } = await openDate(b, ["velocity"]);
    await expect(pass(a, a.ownerId, runId)).rejects.toThrow(/no such date/);
  });

  it("is never written straight into the table", async () => {
    const { runId } = await openDate(a, ["velocity"]);
    await expect(
      app(a, (tx) =>
        tx.query(
          `update repeating_payment_runs set pass_limits = '{velocity}', pass_by = $2,
             pass_at = now() where id = $1`,
          [runId, a.ownerId],
        ),
      ),
    ).rejects.toThrow(/only through app.pass_repeating_date/);
  });

  it("keeps a held date's start", async () => {
    const { runId } = await openDate(a, ["velocity"]);
    await expect(
      db.query("update repeating_payment_runs set state = 'held' where id = $1", [runId]),
    ).rejects.toThrow(/repeating_runs_held/);
    await db.query(
      "update repeating_payment_runs set state = 'held', held_since = now() where id = $1",
      [runId],
    );
  });

  it("takes only the limits an owner can pass", async () => {
    const { runId } = await openDate(a, null);
    await expect(
      db.query(
        "update repeating_payment_runs set limits_stopping = '{payee_allowlist}' where id = $1",
        [runId],
      ),
    ).rejects.toThrow(/limits_stopping/);
  });
});

describe("the amount a yes covers (0052)", () => {
  const amount = (repeatingId: string, minor: number) =>
    db.query(
      `insert into repeating_payment_date_amounts (workspace_id, repeating_id, due_on, amount_minor,
         set_by) values ($1, $2, '2027-01-31', $3, $4)`,
      [a.workspaceId, repeatingId, minor, a.approverId],
    );
  const passedFor = async (runId: string) =>
    (
      await db.query<{ limits: string[]; amount: string }>(
        `select pass_limits as limits, pass_amount_minor::text as amount
         from repeating_payment_runs where id = $1`,
        [runId],
      )
    ).rows[0];

  it("is what the date would pay when the owner said yes", async () => {
    const { repeatingId, runId } = await openDate(a, ["approval_threshold"]);
    await pass(a, a.ownerId, runId);
    expect(await passedFor(runId)).toEqual({ limits: ["approval_threshold"], amount: "15000000" });
    const key = `repeating:${repeatingId}:2027-01-31:1`;
    await deskIntent(a, ["approval_threshold"], a.ownerId, key);
  });

  it("starts again for a higher one, and refuses a payment above it", async () => {
    const { repeatingId, runId } = await openDate(a, ["velocity"]);
    await amount(repeatingId, 14_000_000);
    await pass(a, a.ownerId, runId);
    const key = (n: number) => `repeating:${repeatingId}:2027-01-31:${n}`;
    // deskIntent asks for 15,000,000.
    await expect(deskIntent(a, ["velocity"], a.ownerId, key(1))).rejects.toThrow(
      /no owner's yes covers/,
    );
    await amount(repeatingId, 15_000_000);
    await db.query(
      "update repeating_payment_runs set limits_stopping = '{period_budget}' where id = $1",
      [runId],
    );
    await pass(a, a.ownerId, runId);
    expect(await passedFor(runId)).toEqual({ limits: ["period_budget"], amount: "15000000" });
    await deskIntent(a, ["period_budget"], a.ownerId, key(2));
  });

  it("is never written straight into the table", async () => {
    const { runId } = await openDate(a, ["velocity"]);
    await pass(a, a.ownerId, runId);
    await expect(
      app(a, (tx) =>
        tx.query("update repeating_payment_runs set pass_amount_minor = 900000000 where id = $1", [
          runId,
        ]),
      ),
    ).rejects.toThrow(/only through app.pass_repeating_date/);
  });
});

describe("a payment that carries the yes", () => {
  it("needs an owner's yes given for that date, covering those limits", async () => {
    const { repeatingId, runId } = await openDate(a, ["velocity"]);
    const key = (n: number) => `repeating:${repeatingId}:2027-01-31:${n}`;
    await expect(deskIntent(a, ["velocity"], a.ownerId, key(1))).rejects.toThrow(
      /no owner's yes covers/,
    );
    await pass(a, a.ownerId, runId);
    await expect(deskIntent(a, ["velocity"], a.ownerId)).rejects.toThrow(/no owner's yes covers/);
    await expect(deskIntent(a, ["period_budget"], a.ownerId, key(2))).rejects.toThrow(
      /no owner's yes covers/,
    );
    await expect(
      deskIntent(a, ["velocity"], a.ownerId, `repeating:${repeatingId}:2027-02-28:1`),
    ).rejects.toThrow(/no owner's yes covers/);
    await deskIntent(a, ["velocity"], a.ownerId, key(3));
  });

  it("never names someone who isn't an owner", async () => {
    await expect(deskIntent(a, ["velocity"], a.approverId)).rejects.toThrow(/only an owner's yes/);
  });

  it("never changes once made", async () => {
    await expect(
      db.query(
        "update spend_intents set owner_pass_limits = '{velocity}', owner_pass_by = $2 where id = $1",
        [a.transferIntentId, a.ownerId],
      ),
    ).rejects.toThrow(/immutable/);
  });
});
