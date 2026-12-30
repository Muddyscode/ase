/**
 * Authorise a bill once and Àṣẹ pays it (unit 63), from set-up to the money
 * leaving, against a real schema (PGlite, every migration) and the mock
 * rails. repeating-runner.test.ts stops when a payment is made; here the
 * worker sends it, so these tests say what really left the wallet:
 *   - inside the authority, each date is paid with no tap from anyone;
 *   - outside it, nothing leaves;
 *   - the one yes covers a Claude check that can't answer, a new payee the
 *     owner confirmed and a first payment (unit 68).
 */
import { MOCK_PAYOUT_FEE_MINOR, supabaseTokenVerifier, systemTimer } from "@ase/adapters";
import { tickWorker, verifyIntentReceipt, type Clock } from "@ase/application";
import { errorResponse, v1 } from "@ase/contracts";
import { freshDatabase, seedWorkspace, type SeededWorkspace } from "@ase/db/test-support";
import {
  IntentId,
  PAY_HOUR,
  WorkspaceId,
  instant,
  lagosTime,
  type Instant,
  type LocalDay,
} from "@ase/domain";
import { workerDeps } from "@ase/worker/wiring";
import type { PGlite } from "@electric-sql/pglite";
import type { Hono } from "hono";
import { SignJWT, createLocalJWKSet, exportJWK, generateKeyPair } from "jose";
import { randomUUID } from "node:crypto";
import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createApp } from "../create-app.js";
import { buildDeps, type ApiDeps } from "../deps.js";
import { fakeChecker } from "../test-support/fake-checker.js";
import { pgliteDatabase } from "../test-support/pglite-database.js";

const PROJECT = "https://abcdefghijklmnopqrst.supabase.co";
const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const TOP_UP = 200_000_000n; // ₦2,000,000.00 of sandbox naira

let now: Instant = instant(Date.now());
const clock: Clock = { now: () => now };
const checker = fakeChecker();
const consistent = checker.answer;

let db: PGlite;
let app: Hono;
let deps: ApiDeps;
let worker: ReturnType<typeof workerDeps>;
let sign: (sub: string, signedInSecondsAgo?: number) => Promise<string>;

/** Each test has its own workspace, with money in it. */
let a: SeededWorkspace;
let billerId: string;

const lagosDay = (days: number): LocalDay =>
  new Date(Date.now() + HOUR + days * DAY).toISOString().slice(0, 10);

const naira = (n: number) => ({ minor: String(n * 100), currency: "NGN" });

async function post(
  user: string,
  path: string,
  body: unknown,
  signedInSecondsAgo?: number,
): Promise<Response> {
  return app.request(path, {
    method: "POST",
    headers: {
      authorization: `Bearer ${await sign(user, signedInSecondsAgo)}`,
      [v1.WORKSPACE_HEADER]: a.workspaceId,
      "content-type": "application/json",
    },
    body: JSON.stringify(body),
  });
}

/**
 * The owner's one yes: who is paid, how much, how often. Returns its id. With
 * `confirm`, the bank's name for a new payee, said a minute after signing in.
 */
async function authorise(terms: Record<string, unknown>, confirm?: string): Promise<string> {
  const res = await post(
    a.ownerId,
    "/v1/repeating-payments",
    {
      name: "The bill",
      terms: { every: "month", ends: { kind: "never" }, ...terms },
      ...(confirm === undefined ? {} : { confirmPayeeName: confirm }),
    },
    confirm === undefined ? undefined : 60,
  );
  expect(res.status).toBe(201);
  const saved = v1.repeatingSavedResponse.parse(await res.json());
  expect(saved.approved).toBe(true);
  return saved.item.id;
}

/** The payee has been paid before, so it is not a first payment (ADR 0016 rule 13). */
async function paidBefore(payeeId: string, rail: "transfer" | "bill"): Promise<void> {
  await db.query(
    `insert into spend_intents (workspace_id, agent_id, mandate_id, idempotency_key,
       request_hash, rail, amount_minor, currency, payee_id, task, reason, status)
     values ($1, $2, $3, $4, $5, $6, 350000, 'NGN', $7, 'Pay', 'Done', 'settled')`,
    [a.workspaceId, a.agentId, a.ngnMandateId, `before-${payeeId}`, "0".repeat(64), rail, payeeId],
  );
}

/** The payee is in its first 24 hours on the day it is paid: the test moves the end in place. */
async function stillWaiting(payeeId: string): Promise<void> {
  await db.exec("set session_replication_role = replica");
  try {
    await db.query("update payees set active_from = now() + interval '30 days' where id = $1", [
      payeeId,
    ]);
  } finally {
    await db.exec("set session_replication_role = origin");
  }
}

/** What the hosted worker does each minute: look at what is due, then send. */
async function minuteAt(t: Instant): Promise<void> {
  now = t;
  await deps.repeating.run();
  await tickWorker(worker);
  // A payment that moved wakes its repeating payment, which closes the date.
  await deps.repeating.run();
}

const dates = async (id: string) =>
  (
    await db.query<{ due_on: string; state: string }>(
      `select to_char(due_on, 'YYYY-MM-DD') as due_on, state
       from repeating_payment_runs where repeating_id = $1 order by due_on`,
      [id],
    )
  ).rows;

/** Every payment made for it, with what the engine decided and what was sent. */
const payments = async (id: string) =>
  (
    await db.query<{
      id: string;
      status: string;
      outcome: string;
      reviewed: string[];
      answers: number;
      sent: number;
    }>(
      `select i.id::text, i.status, d.outcome,
              coalesce((select array_agg(c ->> 'rule' order by c ->> 'rule')
                        from jsonb_array_elements(d.checks) c
                        where c ->> 'outcome' <> 'pass'), '{}') as reviewed,
              (select count(*)::int from approvals p where p.intent_id = i.id) as answers,
              (select count(*)::int from rail_attempts r
               where r.intent_id = i.id and r.status = 'succeeded') as sent
       from repeating_payment_attempts t
       join repeating_payment_runs r on r.id = t.run_id
       join spend_intents i on i.id = t.intent_id
       join decisions d on d.intent_id = i.id
       where r.repeating_id = $1 order by r.due_on, t.attempt_no`,
      [id],
    )
  ).rows;

const wallet = async (): Promise<bigint> =>
  BigInt(
    (
      await db.query<{ total: string }>(
        "select sum(amount_minor)::text as total from ledger_entries where account_id = $1",
        [a.walletId],
      )
    ).rows[0]!.total,
  );

const nextLook = async (id: string): Promise<Instant> =>
  instant(
    (
      await db.query<{ next_run_at: Date }>(
        "select next_run_at from repeating_payments where id = $1",
        [id],
      )
    ).rows[0]!.next_run_at.getTime(),
  );

/** Mandates are versioned, never edited; the test lowers the desk's cap in place. */
async function deskCap(minor: number): Promise<void> {
  await db.exec("set session_replication_role = replica");
  try {
    await db.query(
      `update mandates m set single_cap_minor = $2, approval_threshold_minor = $2
       from agents g
       where g.id = m.agent_id and g.is_desk and m.currency = 'NGN' and m.workspace_id = $1`,
      [a.workspaceId, minor],
    );
  } finally {
    await db.exec("set session_replication_role = origin");
  }
}

beforeAll(async () => {
  db = await freshDatabase();
  const keys = await generateKeyPair("ES256", { extractable: true });
  const jwk = { ...(await exportJWK(keys.publicKey)), kid: "t1", alg: "ES256" };
  sign = (sub, signedInSecondsAgo) => {
    const nowS = Math.floor(Date.now() / 1000);
    const claims: Record<string, unknown> = { role: "authenticated" };
    if (signedInSecondsAgo !== undefined) {
      claims["amr"] = [{ method: "password", timestamp: nowS - signedInSecondsAgo }];
    }
    return new SignJWT(claims)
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
  worker = workerDeps(pg, systemTimer, clock, {});
  deps = buildDeps(pg, { clock, checker, tokens, execution: worker, receipts: worker.verify });
  app = createApp(deps);
});

beforeEach(async () => {
  now = instant(Date.now());
  checker.answer = consistent;
  a = await seedWorkspace(db, "Adaeze Studio");
  // The seed leaves a transfer half sent; its own jobs would move this wallet.
  await db.query("update outbox set status = 'done' where workspace_id = $1", [a.workspaceId]);
  billerId = randomUUID();
  await db.query(
    `insert into payees (id, workspace_id, kind, label, biller_id, customer_ref, added_by, active_from)
     values ($1, $2, 'biller', 'Electricity', 'ikedc', '45012345678', $3, now())`,
    [billerId, a.workspaceId, a.ownerId],
  );
  const external = randomUUID();
  await db.query(
    "insert into ledger_accounts (id, workspace_id, kind, currency) values ($1, $2, 'external', 'NGN')",
    [external, a.workspaceId],
  );
  await db.query(
    `insert into ledger_entries (workspace_id, txn_id, account_id, amount_minor, currency)
     values ($1, $2, $3, $5::bigint, 'NGN'), ($1, $2, $4, -$5::bigint, 'NGN')`,
    [a.workspaceId, randomUUID(), a.walletId, external, TOP_UP.toString()],
  );
});

describe("inside the authority", () => {
  it("pays each date by itself: money leaves once, nobody taps, the receipt checks out", async () => {
    await paidBefore(a.payeeId, "transfer");
    const due = lagosDay(4);
    const id = await authorise({
      kind: "transfer",
      payeeId: a.payeeId,
      amount: naira(150_000),
      startsOn: due,
    });
    const before = await wallet();

    // An hour early, nothing has left.
    await minuteAt(instant(lagosTime(due, PAY_HOUR) - HOUR));
    expect(await payments(id)).toEqual([]);
    expect(await wallet()).toBe(before);

    await minuteAt(lagosTime(due, PAY_HOUR));
    expect(await dates(id)).toEqual([{ due_on: due, state: "paid" }]);
    const [first] = await payments(id);
    expect(first).toMatchObject({
      status: "settled",
      outcome: "approve",
      reviewed: [],
      answers: 0,
      sent: 1,
    });
    const each = 15_000_000n + MOCK_PAYOUT_FEE_MINOR;
    expect(await wallet()).toBe(before - each);
    expect(
      await verifyIntentReceipt(worker.verify, WorkspaceId(a.workspaceId), IntentId(first!.id)),
    ).toMatchObject({ kind: "checked", result: { ok: true } });

    // Later the same day: a date is paid once.
    await minuteAt(instant(lagosTime(due, PAY_HOUR) + HOUR));
    expect(await wallet()).toBe(before - each);

    // Next month, still on the same one yes.
    await minuteAt(await nextLook(id));
    const second = (await dates(id))[1]!.due_on;
    await minuteAt(lagosTime(second, PAY_HOUR));
    expect(await dates(id)).toEqual([
      { due_on: due, state: "paid" },
      { due_on: second, state: "paid" },
    ]);
    expect((await payments(id)).map((p) => [p.status, p.answers, p.sent])).toEqual([
      ["settled", 0, 1],
      ["settled", 0, 1],
    ]);
    expect(await wallet()).toBe(before - 2n * each);
  });

  it("pays a bill that changed, up to the most the owner allowed", async () => {
    await paidBefore(billerId, "bill");
    const due = lagosDay(4);
    const id = await authorise({
      kind: "bill",
      payeeId: billerId,
      amount: naira(15_000),
      upTo: naira(20_000),
      startsOn: due,
    });
    const set = await post(a.ownerId, `/v1/repeating-payments/${id}/date-amounts`, {
      dueOn: due,
      amount: naira(20_000),
    });
    expect(set.status).toBe(200);
    const before = await wallet();

    await minuteAt(lagosTime(due, PAY_HOUR));
    expect(await dates(id)).toEqual([{ due_on: due, state: "paid" }]);
    expect(await payments(id)).toMatchObject([
      { status: "settled", reviewed: [], answers: 0, sent: 1 },
    ]);
    expect(await wallet()).toBe(before - 2_000_000n - MOCK_PAYOUT_FEE_MINOR);
  });
});

describe("outside the authority", () => {
  it("above the one-payment limit: nothing leaves, and with no answer it ends unpaid", async () => {
    await paidBefore(a.payeeId, "transfer");
    const due = lagosDay(4);
    const id = await authorise({
      kind: "transfer",
      payeeId: a.payeeId,
      amount: naira(150_000),
      startsOn: due,
    });
    await deskCap(10_000_000); // ₦100,000 a payment
    const before = await wallet();

    await minuteAt(lagosTime(due, PAY_HOUR));
    expect(await dates(id)).toEqual([{ due_on: due, state: "held" }]);
    expect(await payments(id)).toEqual([]);
    expect(await wallet()).toBe(before);

    await minuteAt(instant(lagosTime(due, PAY_HOUR) + 73 * HOUR));
    expect(await dates(id)).toEqual([{ due_on: due, state: "declined" }]);
    expect(await payments(id)).toEqual([]);
    expect(await wallet()).toBe(before);
  });

  it("a bill above its ceiling: nothing leaves, and with no answer it ends unpaid", async () => {
    await paidBefore(billerId, "bill");
    const due = lagosDay(4);
    const id = await authorise({
      kind: "bill",
      payeeId: billerId,
      amount: naira(15_000),
      upTo: naira(20_000),
      startsOn: due,
    });
    const set = await post(a.ownerId, `/v1/repeating-payments/${id}/date-amounts`, {
      dueOn: due,
      amount: naira(25_000),
    });
    expect(set.status).toBe(200);
    const before = await wallet();

    await minuteAt(lagosTime(due, PAY_HOUR));
    expect(await dates(id)).toEqual([{ due_on: due, state: "held" }]);
    expect(await payments(id)).toEqual([]);
    expect(await wallet()).toBe(before);

    await minuteAt(instant(lagosTime(due, PAY_HOUR) + 73 * HOUR));
    expect(await dates(id)).toEqual([{ due_on: due, state: "declined" }]);
    expect(await payments(id)).toEqual([]);
    expect(await wallet()).toBe(before);
  });
});

/** The four rules Michael agreed on 29 December (unit 68). */
describe("what the one yes covers", () => {
  const rent = (due: LocalDay) => ({
    kind: "transfer",
    payeeId: a.payeeId,
    amount: naira(150_000),
    startsOn: due,
  });

  it("rule 1: is paid when Claude can't answer", async () => {
    await paidBefore(a.payeeId, "transfer");
    const due = lagosDay(4);
    const id = await authorise(rent(due));
    checker.answer = { result: "error", reason: null, model: null, cached: false };
    const before = await wallet();

    await minuteAt(lagosTime(due, PAY_HOUR));
    expect(await dates(id)).toEqual([{ due_on: due, state: "paid" }]);
    expect(await payments(id)).toMatchObject([
      { status: "settled", outcome: "approve", reviewed: [], answers: 0, sent: 1 },
    ]);
    expect(await wallet()).toBe(before - 15_000_000n - MOCK_PAYOUT_FEE_MINOR);
  });

  it("rule 1: an answer Claude does give still counts", async () => {
    await paidBefore(a.payeeId, "transfer");
    const due = lagosDay(4);
    const id = await authorise(rent(due));
    checker.answer = {
      result: "unclear",
      reason: "The task is vague.",
      model: "claude-haiku-5-5",
      cached: false,
    };
    const before = await wallet();

    await minuteAt(lagosTime(due, PAY_HOUR));
    expect(await payments(id)).toMatchObject([
      { status: "awaiting_approval", reviewed: ["intent_match"], sent: 0 },
    ]);
    expect(await wallet()).toBe(before);
  });

  it("rule 2: a new payee is paid without its wait once the owner confirms the bank's name", async () => {
    await stillWaiting(a.payeeId);
    const due = lagosDay(4);
    const waits = await authorise(rent(due));
    const id = await authorise({ ...rent(due), amount: naira(140_000) }, "EMEKA OKONKWO");
    const before = await wallet();

    await minuteAt(lagosTime(due, PAY_HOUR));
    expect(await dates(waits)).toEqual([{ due_on: due, state: "failed" }]);
    expect(await dates(id)).toEqual([{ due_on: due, state: "paid" }]);
    expect(await wallet()).toBe(before - 14_000_000n - MOCK_PAYOUT_FEE_MINOR);
  });

  it("rule 2: needs the bank's own name and a sign-in in the last 15 minutes", async () => {
    const body = (confirmPayeeName: string) => ({
      name: "The bill",
      terms: { every: "month", ends: { kind: "never" }, ...rent(lagosDay(4)) },
      confirmPayeeName,
    });
    const wrong = await post(a.ownerId, "/v1/repeating-payments", body("SOMEONE ELSE"), 60);
    expect(wrong.status).toBe(422);
    expect(errorResponse.parse(await wrong.json()).error.details).toMatchObject({
      field: "confirmPayeeName",
    });
    for (const ago of [16 * 60, undefined]) {
      const old = await post(a.ownerId, "/v1/repeating-payments", body("EMEKA OKONKWO"), ago);
      expect(old.status).toBe(401);
      expect(errorResponse.parse(await old.json()).error.code).toBe("fresh_sign_in_required");
    }
  });

  it("rule 3: above its ceiling nothing is paid until the owner allows that one payment", async () => {
    await paidBefore(billerId, "bill");
    const due = lagosDay(4);
    const id = await authorise({
      kind: "bill",
      payeeId: billerId,
      amount: naira(15_000),
      upTo: naira(20_000),
      startsOn: due,
    });
    const amount = (n: number) =>
      post(a.approverId, `/v1/repeating-payments/${id}/date-amounts`, {
        dueOn: due,
        amount: naira(n),
      });
    const allow = () => post(a.ownerId, `/v1/repeating-payments/${id}/pass-limit`, {});
    expect((await amount(25_000)).status).toBe(200);
    const before = await wallet();
    const nine = lagosTime(due, PAY_HOUR);

    await minuteAt(nine);
    expect(await dates(id)).toEqual([{ due_on: due, state: "held" }]);
    expect(await payments(id)).toEqual([]);

    // An approver can't allow it; and a yes doesn't stretch to a higher amount.
    const approver = await post(a.approverId, `/v1/repeating-payments/${id}/pass-limit`, {});
    expect(approver.status).toBe(403);
    expect((await allow()).status).toBe(200);
    const raised = v1.repeatingDateAmountResponse.parse(await (await amount(26_000)).json());
    expect(raised.item.limitCheck).toMatchObject({ limits: ["approval_threshold"], passed: [] });
    await minuteAt(instant(nine + HOUR));
    expect(await payments(id)).toEqual([]);
    expect(await wallet()).toBe(before);

    expect((await allow()).status).toBe(200);
    await minuteAt(instant(nine + 2 * HOUR));
    expect(await dates(id)).toEqual([{ due_on: due, state: "paid" }]);
    expect(await payments(id)).toMatchObject([{ status: "settled", answers: 0, sent: 1 }]);
    expect(await wallet()).toBe(before - 2_600_000n - MOCK_PAYOUT_FEE_MINOR);
  });

  it("rule 4: covers the first payment to its payee", async () => {
    const due = lagosDay(4);
    const id = await authorise(rent(due));
    const before = await wallet();

    await minuteAt(lagosTime(due, PAY_HOUR));
    expect(await dates(id)).toEqual([{ due_on: due, state: "paid" }]);
    expect(await payments(id)).toMatchObject([
      { status: "settled", reviewed: [], answers: 0, sent: 1 },
    ]);
    expect(await wallet()).toBe(before - 15_000_000n - MOCK_PAYOUT_FEE_MINOR);
  });
});
