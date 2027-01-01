/**
 * Migration 0043: the runner that pays repeating payments (unit 47).
 */
import type { PGlite, Transaction } from "@electric-sql/pglite";
import { beforeAll, describe, expect, it } from "vitest";
import { as, freshDatabase } from "./test-support/pglite";
import { seedWorkspace, type SeededWorkspace } from "./test-support/seed";

let db: PGlite;
let a: SeededWorkspace;
let b: SeededWorkspace;

const app = <T>(ws: SeededWorkspace, fn: (tx: Transaction) => Promise<T>) =>
  as(db, { kind: "app", workspaceId: ws.workspaceId }, (tx) => fn(tx), true);

const one = async <T>(sql: string, params: unknown[] = []) =>
  (await db.query<T>(sql, params)).rows[0]!;

async function repeating(ws: SeededWorkspace, status = "active", label = "Rent") {
  return app(ws, async (tx) => {
    const r = await tx.query<{ id: string }>(
      `insert into repeating_payments (workspace_id, label, status, created_by)
       values ($1, $2, $3, $4) returning id`,
      [ws.workspaceId, label, status, ws.ownerId],
    );
    return r.rows[0]!.id;
  });
}

async function terms(ws: SeededWorkspace, repeatingId: string, state = "approved", payee?: string) {
  return app(ws, async (tx) => {
    const r = await tx.query<{ id: string }>(
      `insert into repeating_payment_terms (workspace_id, repeating_id, version, rail, payee_id,
         currency, amount_kind, amount_minor, every, starts_on, ends, state, proposed_by)
       values ($1, $2, 1, 'transfer', $3, 'NGN', 'fixed', 15000000, 'month', '2027-01-31',
         'never', $4, $5)
       returning id`,
      [ws.workspaceId, repeatingId, payee ?? ws.payeeId, state, ws.ownerId],
    );
    return r.rows[0]!.id;
  });
}

async function run(ws: SeededWorkspace, repeatingId: string, termsId: string, due = "2027-01-31") {
  return app(ws, async (tx) => {
    const r = await tx.query<{ id: string }>(
      `insert into repeating_payment_runs (workspace_id, repeating_id, terms_id, due_on, state)
       values ($1, $2, $3, $4, 'upcoming') returning id`,
      [ws.workspaceId, repeatingId, termsId, due],
    );
    return r.rows[0]!.id;
  });
}

const nextRun = async (id: string) =>
  await one<{ next_run_at: Date | null; lease_until: Date | null }>(
    "select next_run_at, lease_until from repeating_payments where id = $1",
    [id],
  );

const clearWake = (id: string) =>
  db.query("update repeating_payments set next_run_at = null, lease_until = null where id = $1", [
    id,
  ]);

beforeAll(async () => {
  db = await freshDatabase();
  a = await seedWorkspace(db, "Runner A");
  b = await seedWorkspace(db, "Runner B");
});

describe("standing approval on a payment", () => {
  it("is only for payments the payments desk prepared", async () => {
    await expect(
      db.query("update spend_intents set standing_approval_minor = 1 where id = $1", [
        a.cardIntentId,
      ]),
    ).rejects.toThrow();
    await expect(
      db.query(
        `insert into spend_intents (workspace_id, agent_id, mandate_id, idempotency_key,
           request_hash, rail, amount_minor, currency, merchant, task, reason,
           standing_approval_minor)
         values ($1, $2, $3, 'key-standing', $4, 'card', 5000, 'USD', 'openai.com', 'Top up',
           'Credits', 5000)`,
        [a.workspaceId, a.agentId, a.usdMandateId, "c".repeat(64)],
      ),
    ).rejects.toThrow(/only the payments desk and the supplier agent/);
  });
});

describe("when the runner looks", () => {
  it("looks at once at a payment set up active, and not at one waiting for approval", async () => {
    const active = await repeating(a, "active");
    const waiting = await repeating(a, "awaiting_approval");
    expect((await nextRun(active)).next_run_at).not.toBeNull();
    expect((await nextRun(waiting)).next_run_at).toBeNull();
  });

  it("looks again whenever the status changes", async () => {
    const r = await repeating(a);
    await clearWake(r);
    await app(a, (tx) =>
      tx.query(
        "update repeating_payments set status = 'paused', pause_reason = 'person' where id = $1",
        [r],
      ),
    );
    expect((await nextRun(r)).next_run_at).not.toBeNull();
  });

  it("looks when terms are approved for an active payment", async () => {
    const r = await repeating(a);
    const t = await terms(a, r, "awaiting_approval");
    await clearWake(r);
    await app(a, (tx) =>
      tx.query("update repeating_payment_terms set state = 'approved' where id = $1", [t]),
    );
    expect((await nextRun(r)).next_run_at).not.toBeNull();
  });
});

describe("a payment that has stopped", () => {
  it("lets only the runner's own columns move", async () => {
    const r = await repeating(a);
    await app(a, (tx) =>
      tx.query("update repeating_payments set status = 'stopped' where id = $1", [r]),
    );
    await app(a, (tx) =>
      tx.query(
        "update repeating_payments set next_run_at = null, lease_until = null, paid_count = paid_count + 1 where id = $1",
        [r],
      ),
    );
    await expect(
      app(a, (tx) => tx.query("update repeating_payments set label = 'Other' where id = $1", [r])),
    ).rejects.toThrow(/stopped repeating payment does not change/);
    await expect(
      app(a, (tx) =>
        tx.query("update repeating_payments set status = 'active' where id = $1", [r]),
      ),
    ).rejects.toThrow(/does not change/);
  });

  it("never lowers the count of payments made", async () => {
    const r = await repeating(a);
    await app(a, (tx) =>
      tx.query("update repeating_payments set paid_count = 2 where id = $1", [r]),
    );
    await expect(
      app(a, (tx) => tx.query("update repeating_payments set paid_count = 1 where id = $1", [r])),
    ).rejects.toThrow(/never go down/);
  });
});

describe("claiming and letting go", () => {
  it("leases what is due so two ticks never work on one payment", async () => {
    const fresh = await freshDatabase();
    const ws = await seedWorkspace(fresh, "Claims");
    const id = (
      await as(
        fresh,
        { kind: "app", workspaceId: ws.workspaceId },
        (tx) =>
          tx.query<{ id: string }>(
            `insert into repeating_payments (workspace_id, label, status, created_by)
             values ($1, 'Rent', 'active', $2) returning id`,
            [ws.workspaceId, ws.ownerId],
          ),
        true,
      )
    ).rows[0]!.id;
    const claim = () =>
      as(
        fresh,
        { kind: "app", workspaceId: null },
        (tx) =>
          tx.query<{ id: string; seen_next_run_at: Date }>(
            "select * from app.claim_repeating(10, 60000, now() + interval '1 second')",
          ),
        true,
      );
    const first = await claim();
    expect(first.rows.map((r) => r.id)).toEqual([id]);
    expect((await claim()).rows).toEqual([]);
    expect(
      (
        await fresh.query<{ due: boolean }>(
          "select app.repeating_due(now() + interval '1 second') due",
        )
      ).rows[0]!.due,
    ).toBe(false);

    // A wake that came while the runner worked is kept when it is sooner.
    const seen = first.rows[0]!.seen_next_run_at;
    await fresh.query("update repeating_payments set next_run_at = now() where id = $1", [id]);
    await as(
      fresh,
      { kind: "app", workspaceId: ws.workspaceId },
      (tx) =>
        tx.query("select app.release_repeating($1, now() + interval '1 day', $2)", [id, seen]),
      true,
    );
    const after = (
      await fresh.query<{ soon: boolean; lease_until: Date | null }>(
        "select next_run_at < now() + interval '1 hour' soon, lease_until from repeating_payments where id = $1",
        [id],
      )
    ).rows[0]!;
    expect(after).toEqual({ soon: true, lease_until: null });
  });

  it("lets go only inside the workspace it works in", async () => {
    const r = await repeating(a);
    await db.query(
      "update repeating_payments set lease_until = now() + interval '1 hour' where id = $1",
      [r],
    );
    await app(b, (tx) => tx.query("select app.release_repeating($1, null, null)", [r]));
    expect((await nextRun(r)).lease_until).not.toBeNull();
  });
});

describe("dates", () => {
  it("are one row per date, never deleted, and final once settled", async () => {
    const r = await repeating(a);
    const t = await terms(a, r);
    const id = await run(a, r, t);
    await expect(run(a, r, t)).rejects.toThrow(/duplicate|unique/);
    await expect(
      app(a, (tx) => tx.query("delete from repeating_payment_runs where id = $1", [id])),
    ).rejects.toThrow();
    await app(a, (tx) =>
      tx.query(
        `update repeating_payment_runs set state = 'paying', attempts = 1, amount_minor = 15000000,
           first_attempt_at = now() where id = $1`,
        [id],
      ),
    );
    await expect(
      app(a, (tx) =>
        tx.query(
          "update repeating_payment_runs set state = 'upcoming', attempts = 0, first_attempt_at = null where id = $1",
          [id],
        ),
      ),
    ).rejects.toThrow(/attempts never go down/);
    await app(a, (tx) =>
      tx.query("update repeating_payment_runs set state = 'paid' where id = $1", [id]),
    );
    const done = await one<{ finished: boolean }>(
      "select finished_at is not null finished from repeating_payment_runs where id = $1",
      [id],
    );
    expect(done.finished).toBe(true);
    await expect(
      app(a, (tx) =>
        tx.query(
          "update repeating_payment_runs set state = 'failed', failure_code = 'x' where id = $1",
          [id],
        ),
      ),
    ).rejects.toThrow(/paid date does not change/);
  });

  it("can't fail without a reason, or wait for a retry without a time", async () => {
    const r = await repeating(a);
    const t = await terms(a, r);
    const id = await run(a, r, t);
    await expect(
      app(a, (tx) =>
        tx.query(
          "update repeating_payment_runs set state = 'skipped', failure_code = 'x' where id = $1",
          [id],
        ),
      ),
    ).rejects.toThrow();
    await expect(
      app(a, (tx) =>
        tx.query(
          `update repeating_payment_runs set state = 'retry_wait', attempts = 1, amount_minor = 1,
             first_attempt_at = now() where id = $1`,
          [id],
        ),
      ),
    ).rejects.toThrow();
  });

  it("stay inside their workspace", async () => {
    const r = await repeating(a);
    const t = await terms(a, r);
    await run(a, r, t, "2027-02-28");
    const seen = await app(b, (tx) =>
      tx.query("select id from repeating_payment_runs where repeating_id = $1", [r]),
    );
    expect(seen.rows).toEqual([]);
  });
});

describe("attempts", () => {
  it("learn their payment once and are never deleted", async () => {
    const r = await repeating(a);
    const t = await terms(a, r);
    const id = await run(a, r, t, "2027-03-31");
    await app(a, (tx) =>
      tx.query(
        "insert into repeating_payment_attempts (workspace_id, run_id, attempt_no) values ($1, $2, 1)",
        [a.workspaceId, id],
      ),
    );
    await app(a, (tx) =>
      tx.query("update repeating_payment_attempts set intent_id = $1 where run_id = $2", [
        a.cardIntentId,
        id,
      ]),
    );
    await expect(
      app(a, (tx) =>
        tx.query("update repeating_payment_attempts set intent_id = null where run_id = $1", [id]),
      ),
    ).rejects.toThrow(/only learns its payment, once/);
    await expect(
      app(a, (tx) => tx.query("delete from repeating_payment_attempts where run_id = $1", [id])),
    ).rejects.toThrow();
  });

  it("wake the runner when their payment moves", async () => {
    const r = await repeating(a);
    const t = await terms(a, r);
    const id = await run(a, r, t, "2027-04-30");
    const intent = await one<{ id: string; status: string }>(
      `insert into spend_intents (workspace_id, agent_id, mandate_id, idempotency_key,
         request_hash, rail, amount_minor, currency, merchant, task, reason)
       values ($1, $2, $3, 'key-wake', $4, 'card', 5000, 'USD', 'openai.com', 'Top up', 'Credits')
       returning id, status`,
      [a.workspaceId, a.agentId, a.usdMandateId, "d".repeat(64)],
    );
    await app(a, (tx) =>
      tx.query(
        `insert into repeating_payment_attempts (workspace_id, run_id, attempt_no, intent_id)
         values ($1, $2, 1, $3)`,
        [a.workspaceId, id, intent.id],
      ),
    );
    await clearWake(r);
    const next = await one<{ to_status: string }>(
      "select to_status from app.intent_transitions where from_status = $1 order by to_status limit 1",
      [intent.status],
    );
    await db.query("update spend_intents set status = $1 where id = $2", [
      next.to_status,
      intent.id,
    ]);
    expect((await nextRun(r)).next_run_at).not.toBeNull();
  });
});

describe("notices", () => {
  it("go to owners and trusted approvers, as each one's switch allows", async () => {
    const r = await repeating(a, "active", "Water bill");
    await db.query(
      `insert into notification_preferences (workspace_id, user_id, repeating_payments)
       values ($1, $2, false)`,
      [a.workspaceId, a.approverId],
    );
    await app(a, (tx) =>
      tx.query("select app.notify_repeating($1, 'Water bill pays tomorrow', 'Body')", [r]),
    );
    const got = await db.query<{ user_id: string; kind: string }>(
      "select user_id, kind from notifications where repeating_id = $1",
      [r],
    );
    expect(got.rows).toEqual([{ user_id: a.ownerId, kind: "repeating_payment" }]);
  });

  it("are refused for another workspace's payment", async () => {
    const r = await repeating(a);
    await expect(
      app(b, (tx) => tx.query("select app.notify_repeating($1, 'T', 'B')", [r])),
    ).rejects.toThrow(/not a repeating payment of this workspace/);
  });

  it("of this kind always name their payment", async () => {
    await expect(
      db.query(
        `insert into notifications (workspace_id, user_id, kind, title, body)
         values ($1, $2, 'repeating_payment', 'T', 'B')`,
        [a.workspaceId, a.ownerId],
      ),
    ).rejects.toThrow(/notifications_repeating_kind/);
  });
});

describe("a change of the payee's bank details (rule 10)", () => {
  it("pauses what pays the old details until someone approves again", async () => {
    const r = await repeating(a, "active", "Supplier rent");
    await terms(a, r);
    const other = await repeating(b, "active", "Not touched");
    await terms(b, other);
    await app(a, (tx) =>
      tx.query(
        `insert into payees (workspace_id, kind, label, bank_code, account_number, verified_name,
           added_by, active_from, replaces_payee_id)
         values ($1, 'bank_account', 'Rider: Emeka O.', '058', '0987654321', 'EMEKA OKONKWO',
           $2, now(), $3)`,
        [a.workspaceId, a.ownerId, a.payeeId],
      ),
    );
    const paused = await one<{ status: string; pause_reason: string }>(
      "select status, pause_reason from repeating_payments where id = $1",
      [r],
    );
    expect(paused).toEqual({ status: "paused", pause_reason: "bank_change" });
    const notice = await one<{ title: string }>(
      "select title from notifications where repeating_id = $1 and user_id = $2",
      [r, a.ownerId],
    );
    expect(notice.title).toBe("Supplier rent is paused");
    const untouched = await one<{ status: string }>(
      "select status from repeating_payments where id = $1",
      [other],
    );
    expect(untouched.status).toBe("active");
  });
});
