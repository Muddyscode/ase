/**
 * The repeating payment runner (migration 0043) against a real schema
 * (PGlite, every migration), with a clock the test moves: the reminder the
 * day before, the payment on the day through the payments desk, a refusal
 * that is not tried again, and a pause that skips the next date.
 */
import type { Clock } from "@ase/application";
import { supabaseTokenVerifier, systemTimer } from "@ase/adapters";
import { v1 } from "@ase/contracts";
import { freshDatabase, seedWorkspace, type SeededWorkspace } from "@ase/db/test-support";
import { addDays, instant, lagosTime, PAY_HOUR, type Instant, type LocalDay } from "@ase/domain";
import { workerDeps } from "@ase/worker/wiring";
import type { PGlite } from "@electric-sql/pglite";
import type { Hono } from "hono";
import { SignJWT, createLocalJWKSet, exportJWK, generateKeyPair } from "jose";
import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createApp } from "../create-app.js";
import { buildDeps, type ApiDeps } from "../deps.js";
import { fakeChecker } from "../test-support/fake-checker.js";
import { pgliteDatabase } from "../test-support/pglite-database.js";

const PROJECT = "https://abcdefghijklmnopqrst.supabase.co";
const DAY = 86_400_000;

let now: Instant = instant(Date.now());
const clock: Clock = { now: () => now };

let db: PGlite;
let app: Hono;
let deps: ApiDeps;
let a: SeededWorkspace;
let sign: (sub: string) => Promise<string>;

const lagosDay = (days: number): LocalDay =>
  new Date(Date.now() + 3_600_000 + days * DAY).toISOString().slice(0, 10);

async function setUp(startsOn: LocalDay, name: string): Promise<string> {
  const res = await app.request("/v1/repeating-payments", {
    method: "POST",
    headers: {
      authorization: `Bearer ${await sign(a.ownerId)}`,
      [v1.WORKSPACE_HEADER]: a.workspaceId,
      "content-type": "application/json",
    },
    body: JSON.stringify({
      name,
      terms: {
        kind: "transfer",
        payeeId: a.payeeId,
        amount: { minor: "15000000", currency: "NGN" },
        every: "month",
        startsOn,
        ends: { kind: "never" },
      },
    }),
  });
  expect(res.status).toBe(201);
  return v1.repeatingSavedResponse.parse(await res.json()).item.id;
}

const runs = async (id: string) =>
  (
    await db.query<{
      due_on: string;
      state: string;
      attempts: number;
      failure_code: string | null;
    }>(
      `select to_char(due_on, 'YYYY-MM-DD') as due_on, state, attempts, failure_code
       from repeating_payment_runs where repeating_id = $1 order by due_on`,
      [id],
    )
  ).rows;

const payment = async (id: string) =>
  (
    await db.query<{
      status: string;
      paid_count: number;
      failures_in_row: number;
      next_run_at: Date | null;
      lease_until: Date | null;
    }>(
      `select status, paid_count, failures_in_row, next_run_at, lease_until
       from repeating_payments where id = $1`,
      [id],
    )
  ).rows[0]!;

const notices = async (id: string) =>
  (
    await db.query<{ title: string; body: string; user_id: string }>(
      `select title, body, user_id::text from notifications
       where repeating_id = $1 order by created_at, id`,
      [id],
    )
  ).rows;

/** Runs the runner at `t` until it has nothing more to do now. */
async function runAt(t: Instant) {
  now = t;
  return deps.repeating.run();
}

beforeAll(async () => {
  db = await freshDatabase();
  a = await seedWorkspace(db, "Adaeze Home");
  const keys = await generateKeyPair("ES256", { extractable: true });
  const jwk = { ...(await exportJWK(keys.publicKey)), kid: "t1", alg: "ES256" };
  sign = (sub) => {
    const nowS = Math.floor(Date.now() / 1000);
    return new SignJWT({ role: "authenticated" })
      .setProtectedHeader({ alg: "ES256", kid: "t1" })
      .setSubject(sub)
      .setIssuer(`${PROJECT}/auth/v1`)
      .setAudience("authenticated")
      .setIssuedAt(nowS - 60)
      .setExpirationTime(nowS + 600)
      .sign(keys.privateKey);
  };
  const tokens = supabaseTokenVerifier({
    projectUrl: PROJECT,
    keys: createLocalJWKSet({ keys: [jwk] }),
  });
  const pg = pgliteDatabase(db);
  const wired = workerDeps(pg, systemTimer, clock, {});
  deps = buildDeps(pg, {
    clock,
    checker: fakeChecker(),
    tokens,
    execution: wired,
    receipts: wired.verify,
  });
  app = createApp(deps);
});

describe("the runner on Postgres", () => {
  // Each payment is set up today; the runner's ticks move the clock on from there.
  beforeEach(() => {
    now = instant(Date.now());
  });

  it("checks 3 days ahead, reminds the day before, then pays through the desk", async () => {
    const due = lagosDay(6);
    const id = await setUp(due, "Rent");
    // Set up today: the runner looks at once and waits for the check 3 days before.
    const first = await runAt(instant(Date.now()));
    expect(first.looked).toBe(1);
    expect(await runs(id)).toEqual([]);
    expect((await payment(id)).next_run_at?.getTime()).toBe(lagosTime(addDays(due, -3), PAY_HOUR));

    // The check finds no limit in the way, so nobody hears yet.
    await runAt(lagosTime(addDays(due, -3), PAY_HOUR));
    expect(await runs(id)).toMatchObject([{ due_on: due, state: "upcoming" }]);
    expect(await notices(id)).toEqual([]);
    expect((await payment(id)).next_run_at?.getTime()).toBe(lagosTime(addDays(due, -1), PAY_HOUR));

    const reminded = await runAt(lagosTime(addDays(due, -1), PAY_HOUR));
    expect(reminded.reminded).toBe(1);
    expect(await runs(id)).toMatchObject([{ due_on: due, state: "upcoming" }]);
    // Owners and approvers can pause it (rule 11), so both hear.
    const told = (await notices(id)).filter((n) => n.user_id === a.ownerId);
    expect(told).toHaveLength(1);
    expect(told[0]).toMatchObject({ title: "Rent pays tomorrow", user_id: a.ownerId });
    expect((await payment(id)).lease_until).toBeNull();

    const paid = await runAt(lagosTime(due, PAY_HOUR));
    expect(paid.errors).toBe(0);
    expect(await runs(id)).toMatchObject([{ due_on: due, state: "paying", attempts: 1 }]);
    const made = await db.query<{
      idempotency_key: string;
      amount_minor: string;
      standing_approval_minor: string;
      prepared_by: string;
      is_desk: boolean;
    }>(
      `select i.idempotency_key, i.amount_minor::text, i.standing_approval_minor::text,
              i.prepared_by::text, g.is_desk
       from repeating_payment_attempts t
       join repeating_payment_runs r on r.id = t.run_id
       join spend_intents i on i.id = t.intent_id
       join agents g on g.id = i.agent_id
       where r.repeating_id = $1`,
      [id],
    );
    expect(made.rows).toEqual([
      {
        idempotency_key: `repeating:${id}:${due}:1`,
        amount_minor: "15000000",
        standing_approval_minor: "15000000",
        prepared_by: a.ownerId,
        is_desk: true,
      },
    ]);
  });

  it("a refusal fails the date, is not tried again, and counts toward a pause", async () => {
    const due = lagosDay(4);
    const id = await setUp(due, "School fees");
    expect((await runAt(lagosTime(due, PAY_HOUR))).errors).toBe(0);
    expect(await runs(id)).toMatchObject([{ state: "paying" }]);
    const intent = (
      await db.query<{ id: string; workspace_id: string }>(
        `select i.id::text, i.workspace_id::text from repeating_payment_attempts t
         join repeating_payment_runs r on r.id = t.run_id
         join spend_intents i on i.id = t.intent_id where r.repeating_id = $1`,
        [id],
      )
    ).rows[0]!;
    // As the bank refusing it would leave it (0013): failed, with its reason.
    await db.exec("set session_replication_role = replica");
    try {
      await db.query("update spend_intents set status = 'failed' where id = $1", [intent.id]);
      await db.query(
        `insert into intent_failures (workspace_id, intent_id, code, message)
         values ($1, $2, 'payout_refused', 'The bank refused this payment.')`,
        [intent.workspace_id, intent.id],
      );
    } finally {
      await db.exec("set session_replication_role = origin");
    }
    await db.query("update repeating_payments set next_run_at = now() where id = $1", [id]);

    const report = await runAt(lagosTime(due, PAY_HOUR + 1));
    expect(report.failed).toBe(1);
    expect(await runs(id)).toMatchObject([
      { state: "failed", attempts: 1, failure_code: "payout_refused" },
    ]);
    expect(await payment(id)).toMatchObject({ status: "active", failures_in_row: 1 });
    expect((await notices(id)).at(-1)!.title).toBe("School fees was not paid");
  });

  it("a paused payment skips its next date, and two ticks never share one", async () => {
    const due = lagosDay(5);
    const id = await setUp(due, "Gym");
    await runAt(lagosTime(addDays(due, -1), PAY_HOUR));
    expect(await runs(id)).toMatchObject([{ state: "upcoming" }]);
    await db.query(
      "update repeating_payments set status = 'paused', pause_reason = 'person' where id = $1",
      [id],
    );
    // The pause woke it; while one tick holds the lease, another can't take it.
    const t = lagosTime(addDays(due, -1), PAY_HOUR + 1);
    const held = await db.query<{ id: string }>(
      "select id::text from app.claim_repeating(25, 60000, $1::timestamptz)",
      [new Date(t)],
    );
    expect(held.rows.map((r) => r.id)).toContain(id);
    const second = await db.query<{ id: string }>(
      "select id::text from app.claim_repeating(25, 60000, $1::timestamptz)",
      [new Date(t)],
    );
    expect(second.rows.map((r) => r.id)).not.toContain(id);
    // Once the lease runs out, the runner takes it and skips the date.
    await runAt(instant(t + 61_000));
    expect(await runs(id)).toMatchObject([{ state: "skipped" }]);
    expect((await payment(id)).next_run_at).toBeNull();
  });

  it("a cap that stops a date: warns, holds it, and an owner's yes pays it past the cap", async () => {
    const desk = (
      await db.query<{ id: string; single_cap_minor: string; approval_threshold_minor: string }>(
        `select m.id, m.single_cap_minor::text, m.approval_threshold_minor::text
         from mandates m join agents g on g.id = m.agent_id
         where g.workspace_id = $1 and g.is_desk and m.currency = 'NGN' and m.revoked_at is null`,
        [a.workspaceId],
      )
    ).rows[0]!;
    const due = lagosDay(7);
    const id = await setUp(due, "Office rent");
    // Mandates are versioned, never edited; the test lowers the cap in place.
    const asTable = async (sql: string, params: unknown[]) => {
      await db.exec("set session_replication_role = replica");
      try {
        await db.query(sql, params);
      } finally {
        await db.exec("set session_replication_role = origin");
      }
    };
    await asTable(
      `update mandates set single_cap_minor = 10000000,
         approval_threshold_minor = least(approval_threshold_minor, 10000000) where id = $1`,
      [desk.id],
    );
    try {
      await runAt(lagosTime(addDays(due, -3), PAY_HOUR));
      const planned = await db.query<{ state: string; limits_stopping: string[] }>(
        "select state, limits_stopping from repeating_payment_runs where repeating_id = $1",
        [id],
      );
      expect(planned.rows).toEqual([
        { state: "upcoming", limits_stopping: ["single_payment_cap"] },
      ]);
      expect((await notices(id)).map((n) => n.title)).toContain(
        "Office rent may be stopped by a limit",
      );

      await runAt(lagosTime(due, PAY_HOUR));
      expect(await runs(id)).toMatchObject([{ due_on: due, state: "held" }]);

      const read = (who: string) =>
        sign(who).then((t) =>
          app.request(`/v1/repeating-payments/${id}`, {
            headers: { authorization: `Bearer ${t}`, [v1.WORKSPACE_HEADER]: a.workspaceId },
          }),
        );
      const held = v1.repeatingItem.parse(await (await read(a.ownerId)).json());
      expect(held.limitCheck).toMatchObject({
        dueOn: due,
        state: "held",
        limits: ["single_payment_cap"],
        passed: [],
        passedBy: null,
      });
      expect(held.limitCheck?.declinesAt).not.toBeNull();

      const passAs = async (who: string) =>
        app.request(`/v1/repeating-payments/${id}/pass-limit`, {
          method: "POST",
          headers: {
            authorization: `Bearer ${await sign(who)}`,
            [v1.WORKSPACE_HEADER]: a.workspaceId,
            "content-type": "application/json",
          },
          body: "{}",
        });
      expect((await passAs(a.approverId)).status).toBe(403);
      const ok = await passAs(a.ownerId);
      expect(ok.status).toBe(200);
      const passed = v1.repeatingItem.parse(await ok.json());
      expect(passed.limitCheck).toMatchObject({
        passed: ["single_payment_cap"],
        passedBy: a.ownerId,
      });
      expect((await passAs(a.ownerId)).status).toBe(409);

      await runAt(lagosTime(due, PAY_HOUR + 1));
      expect(await runs(id)).toMatchObject([{ due_on: due, state: "paying" }]);
      const made = await db.query<{
        status: string;
        owner_pass_limits: string[];
        owner_pass_by: string;
      }>(
        `select i.status, i.owner_pass_limits, i.owner_pass_by::text
         from repeating_payment_attempts t
         join repeating_payment_runs r on r.id = t.run_id
         join spend_intents i on i.id = t.intent_id
         where r.repeating_id = $1`,
        [id],
      );
      expect(made.rows).toHaveLength(1);
      expect(made.rows[0]).toMatchObject({
        owner_pass_limits: ["single_payment_cap"],
        owner_pass_by: a.ownerId,
      });
      expect(made.rows[0]!.status).not.toBe("blocked");
    } finally {
      await asTable(
        "update mandates set single_cap_minor = $2, approval_threshold_minor = $3 where id = $1",
        [desk.id, desk.single_cap_minor, desk.approval_threshold_minor],
      );
    }
  });
});
