/**
 * Authorise a bill once and Àṣẹ pays it (unit 63), from set-up to the money
 * leaving, against a real schema (PGlite, every migration) and the mock
 * rails. repeating-runner.test.ts stops when a payment is made; here the
 * worker sends it, so these tests say what really left the wallet:
 *   - inside the authority, each date is paid with no tap from anyone;
 *   - outside it, nothing leaves;
 *   - two checks still ask for a person inside it (see unit-63.md).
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
let sign: (sub: string) => Promise<string>;

/** Each test has its own workspace, with money in it. */
let a: SeededWorkspace;
let billerId: string;

const lagosDay = (days: number): LocalDay =>
  new Date(Date.now() + HOUR + days * DAY).toISOString().slice(0, 10);

const naira = (n: number) => ({ minor: String(n * 100), currency: "NGN" });

async function post(user: string, path: string, body: unknown): Promise<Response> {
  return app.request(path, {
    method: "POST",
    headers: {
      authorization: `Bearer ${await sign(user)}`,
      [v1.WORKSPACE_HEADER]: a.workspaceId,
      "content-type": "application/json",
    },
    body: JSON.stringify(body),
  });
}

/** The owner's one yes: who is paid, how much, how often. Returns its id. */
async function authorise(terms: Record<string, unknown>): Promise<string> {
  const res = await post(a.ownerId, "/v1/repeating-payments", {
    name: "The bill",
    terms: { every: "month", ends: { kind: "never" }, ...terms },
  });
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
    expect(await payments(id)).toMatchObject([
      { status: "awaiting_approval", outcome: "review", answers: 0, sent: 0 },
    ]);
    expect(await wallet()).toBe(before);

    now = instant(lagosTime(due, PAY_HOUR) + 25 * HOUR);
    await worker.expireHeld();
    await minuteAt(now);
    expect(await dates(id)).toEqual([{ due_on: due, state: "declined" }]);
    expect(await payments(id)).toMatchObject([{ status: "expired", sent: 0 }]);
    expect(await wallet()).toBe(before);
  });
});

/**
 * What the code does today, for Michael to decide. Changing either would
 * loosen a check, so each is written down here rather than changed.
 */
describe("still asks for a person inside the authority", () => {
  it("the first payment to a payee waits, and the owner who set it up can't answer", async () => {
    const due = lagosDay(4);
    const id = await authorise({
      kind: "transfer",
      payeeId: a.payeeId,
      amount: naira(150_000),
      startsOn: due,
    });
    const before = await wallet();

    await minuteAt(lagosTime(due, PAY_HOUR));
    const [made] = await payments(id);
    expect(made).toMatchObject({
      status: "awaiting_approval",
      reviewed: ["needs_person"],
      sent: 0,
    });
    expect(await wallet()).toBe(before);

    const res = await post(a.ownerId, `/v1/approvals/${made!.id}`, { answer: "approve" });
    expect(res.status).toBe(403);
    expect(errorResponse.parse(await res.json()).error.details).toMatchObject({
      reason: "prepared_it",
    });
  });

  it("a Claude check that can't answer makes the date wait", async () => {
    await paidBefore(a.payeeId, "transfer");
    const due = lagosDay(4);
    const id = await authorise({
      kind: "transfer",
      payeeId: a.payeeId,
      amount: naira(150_000),
      startsOn: due,
    });
    checker.answer = { result: "error", reason: null, model: null, cached: false };
    const before = await wallet();

    await minuteAt(lagosTime(due, PAY_HOUR));
    const [made] = await payments(id);
    expect(made).toMatchObject({ status: "awaiting_approval", outcome: "review", sent: 0 });
    expect(made!.reviewed).not.toContain("needs_person");
    expect(await wallet()).toBe(before);
  });
});
