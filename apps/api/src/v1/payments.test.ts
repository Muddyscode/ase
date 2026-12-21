/**
 * ADR 0018, 4.5 against a real schema (PGlite, every migration, as ase_app):
 * the payments list and its filters, one payment's story, and checking one
 * payment's receipt.
 */
import { sealReceipt, type Clock } from "@ase/application";
import { supabaseTokenVerifier, systemTimer } from "@ase/adapters";
import { errorResponse, paymentDetailResponse, v1 } from "@ase/contracts";
import { freshDatabase, seedWorkspace, type SeededWorkspace } from "@ase/db/test-support";
import { instant, type IntentId, type WorkspaceId } from "@ase/domain";
import { workerDeps } from "@ase/worker/wiring";
import type { PGlite } from "@electric-sql/pglite";
import type { Hono } from "hono";
import { SignJWT, createLocalJWKSet, exportJWK, generateKeyPair } from "jose";
import { randomUUID } from "node:crypto";
import { beforeAll, describe, expect, it } from "vitest";
import { createApp } from "../create-app.js";
import { buildDeps } from "../deps.js";
import { fakeChecker } from "../test-support/fake-checker.js";
import { pgliteDatabase } from "../test-support/pglite-database.js";

const PROJECT = "https://abcdefghijklmnopqrst.supabase.co";
const clock: Clock = { now: () => instant(Date.now()) };

let db: PGlite;
let app: Hono;
let wired: ReturnType<typeof workerDeps>;
let a: SeededWorkspace;
let b: SeededWorkspace;
let mandateId: string;
let otherPayee: string;
let sign: (sub: string) => Promise<string>;

async function call(user: string, path: string, ws: SeededWorkspace = a): Promise<Response> {
  return app.request(path, {
    headers: { authorization: `Bearer ${await sign(user)}`, [v1.WORKSPACE_HEADER]: ws.workspaceId },
  });
}
async function answer(user: string, id: string, body: unknown): Promise<Response> {
  return app.request(`/v1/approvals/${id}`, {
    method: "POST",
    headers: {
      authorization: `Bearer ${await sign(user)}`,
      [v1.WORKSPACE_HEADER]: a.workspaceId,
      "content-type": "application/json",
    },
    body: JSON.stringify(body),
  });
}

const code = async (res: Response) => errorResponse.parse(await res.json()).error;

async function memberOfA(role: string): Promise<string> {
  const id = randomUUID();
  await db.query("insert into auth.users (id) values ($1)", [id]);
  await db.query("insert into members (workspace_id, user_id, role) values ($1, $2, $3)", [
    a.workspaceId,
    id,
    role,
  ]);
  return id;
}

/** A naira transfer the engine held, made at `createdAt` (default: now). */
async function held(
  amountMinor: bigint,
  opts: { payeeId?: string; createdAt?: string } = {},
): Promise<string> {
  const id = randomUUID();
  await db.query(
    `insert into spend_intents (id, workspace_id, agent_id, mandate_id, idempotency_key,
       request_hash, rail, amount_minor, currency, payee_id, task, reason, created_at)
     values ($1, $2, $3, $4, $5, $6, 'transfer', $7, 'NGN', $8, 'Pay the supplier',
       'Invoice 77', coalesce($9::timestamptz, now()))`,
    [
      id,
      a.workspaceId,
      a.agentId,
      mandateId,
      `key-${id}`,
      "f".repeat(64),
      amountMinor.toString(),
      opts.payeeId ?? a.payeeId,
      opts.createdAt ?? null,
    ],
  );
  await db.query(
    `insert into decisions (workspace_id, intent_id, outcome, checks, decided_by)
     values ($1, $2, 'review', '[]', 'engine')`,
    [a.workspaceId, id],
  );
  for (const status of ["evaluating", "awaiting_approval"]) {
    await db.query("update spend_intents set status = $1 where id = $2", [status, id]);
  }
  return id;
}

const list = async (user: string, query = "") => {
  const res = await call(user, `/v1/payments${query}`);
  expect(res.status).toBe(200);
  return v1.paymentsResponse.parse(await res.json());
};

beforeAll(async () => {
  db = await freshDatabase({ nightPayments: true });
  a = await seedWorkspace(db, "Kola Foods");
  b = await seedWorkspace(db, "Other Ltd");
  mandateId = randomUUID();
  await db.query(
    `insert into mandates (id, workspace_id, agent_id, version, purpose, currency, period,
       budget_minor, single_cap_minor, approval_threshold_minor, payee_rules,
       max_requests_per_hour, active_from)
     values ($1, $2, $3, 3, 'Supplier payments', 'NGN', 'month', 10000000000, 2000000000,
       100000, '{"transfer": {"payeeIds": [], "tags": ["riders"]}}', 60, now())`,
    [mandateId, a.workspaceId, a.agentId],
  );
  otherPayee = (
    await db.query<{ id: string }>(
      `insert into payees (workspace_id, kind, label, bank_code, account_number, verified_name,
         added_by, active_from)
       values ($1, 'bank_account', 'Second supplier', '058', '0123456789', 'SECOND SUPPLIER',
         $2, now()) returning id`,
      [a.workspaceId, a.ownerId],
    )
  ).rows[0]!.id;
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
  wired = workerDeps(pg, systemTimer, clock, {});
  app = createApp(
    buildDeps(pg, {
      clock,
      checker: fakeChecker(),
      tokens,
      execution: wired,
      receipts: wired.verify,
    }),
  );
});

describe("GET /v1/payments", () => {
  it("lists every intent of the workspace, newest first, and pages with a cursor", async () => {
    const first = await held(100_000n);
    const second = await held(200_000n);
    const third = await held(300_000n);

    const all = await list(a.ownerId);
    const ids = all.items.map((i) => i.intentId);
    expect(ids.slice(0, 3)).toEqual([third, second, first]);
    // The seeded intents are there too, in their own states.
    expect(new Set(all.items.map((i) => i.status)).size).toBeGreaterThan(1);
    expect(all.next).toBeNull();

    const page1 = await list(a.ownerId, "?limit=2");
    expect(page1.items.map((i) => i.intentId)).toEqual([third, second]);
    expect(page1.next).not.toBeNull();
    const page2 = await list(a.ownerId, `?limit=2&before=${page1.next ?? ""}`);
    expect(page2.items[0]?.intentId).toBe(first);

    // Another workspace sees none of them.
    const theirs = await call(b.ownerId, "/v1/payments", b);
    const other = v1.paymentsResponse.parse(await theirs.json());
    expect(other.items.map((i) => i.intentId)).not.toContain(first);
  });

  it("filters by state and payee", async () => {
    const toOther = await held(150_000n, { payeeId: otherPayee });
    const waiting = await list(a.ownerId, "?state=awaiting_approval");
    expect(waiting.items.every((i) => i.status === "awaiting_approval")).toBe(true);
    expect(waiting.items.map((i) => i.intentId)).toContain(toOther);

    const byPayee = await list(a.ownerId, `?payeeId=${otherPayee}`);
    expect(byPayee.items.map((i) => i.intentId)).toEqual([toOther]);
  });

  it("filters by day in the workspace's time zone (Lagos, an hour ahead of UTC)", async () => {
    // 23:30 UTC on 1 March is 00:30 on 2 March in Lagos.
    const late = await held(110_000n, { createdAt: "2026-03-01T23:30:00Z" });
    const on2 = await list(a.ownerId, "?from=2026-03-02&to=2026-03-02");
    expect(on2.items.map((i) => i.intentId)).toEqual([late]);
    const on1 = await list(a.ownerId, "?from=2026-03-01&to=2026-03-01");
    expect(on1.items.map((i) => i.intentId)).not.toContain(late);
    const since = await list(a.ownerId, "?from=2026-03-02");
    expect(since.items.map((i) => i.intentId)).toContain(late);
  });

  it("refuses developers, a bad state, a bad cursor and a backwards range", async () => {
    const dev = await memberOfA("developer");
    const res = await call(dev, "/v1/payments");
    expect(res.status).toBe(403);
    expect((await code(res)).code).toBe("forbidden");

    for (const q of ["?state=paid", "?before=nope", "?limit=51", "?from=2026-13-01"]) {
      expect((await call(a.ownerId, `/v1/payments${q}`)).status).toBe(400);
    }
    const backwards = await call(a.ownerId, "/v1/payments?from=2026-03-02&to=2026-03-01");
    expect(backwards.status).toBe(400);

    // Payers and finance viewers read them.
    for (const role of ["payer", "finance_viewer"]) {
      expect((await call(await memberOfA(role), "/v1/payments")).status).toBe(200);
    }
  });
});

describe("GET /v1/payments/:id and the receipt check", () => {
  it("shows the decision, the answers and, once sealed, a receipt that verifies", async () => {
    const id = await held(250_000n);
    expect(
      (await answer(a.approverId, id, { answer: "decline", reason: "Not this month" })).status,
    ).toBe(200);

    const before = await call(a.approverId, `/v1/payments/${id}`);
    expect(before.status).toBe(200);
    const detail = paymentDetailResponse.parse(await before.json());
    expect(detail.intent.status).toBe("rejected");
    expect(detail.payment.answers).toMatchObject([
      { userId: a.approverId, step: 1, answer: "decline", reason: "Not this month" },
    ]);
    expect(detail.payment.nairaValue).toEqual({ minor: "250000", currency: "NGN" });
    expect(detail.decisions.map((d) => d.outcome)).toEqual(["review", "block"]);
    expect(detail.receipt).toBeNull();

    // Nothing sealed yet: the check says so, and doesn't pretend it holds.
    const unsealed = v1.receiptVerifyResponse.parse(
      await (await call(a.ownerId, `/v1/receipts/${id}/verify`)).json(),
    );
    expect(unsealed).toMatchObject({ ok: false, problem: { code: "missing_receipt", seq: null } });

    await sealReceipt(wired.seal, a.workspaceId as WorkspaceId, id as IntentId);

    const after = paymentDetailResponse.parse(
      await (await call(a.ownerId, `/v1/payments/${id}`)).json(),
    );
    expect(after.receipt).toMatchObject({ entries: 1 });
    expect(after.receipt?.seq).toMatch(/^[0-9]+$/);
    expect(after.receipt?.keyIds).toHaveLength(1);

    const res = await call(a.ownerId, `/v1/receipts/${id}/verify`);
    expect(res.status).toBe(200);
    expect(v1.receiptVerifyResponse.parse(await res.json())).toEqual({
      intentId: id,
      ok: true,
      entries: 1,
      problem: null,
    });
  });

  it("answers 404 for another workspace's payment and 403 for developers", async () => {
    const id = await held(120_000n);
    expect((await call(b.ownerId, `/v1/payments/${id}`, b)).status).toBe(404);
    expect((await call(b.ownerId, `/v1/receipts/${id}/verify`, b)).status).toBe(404);
    expect((await call(a.ownerId, `/v1/payments/${randomUUID()}`)).status).toBe(404);
    expect((await call(a.ownerId, "/v1/payments/not-an-id")).status).toBe(404);
    const dev = await memberOfA("developer");
    expect((await call(dev, `/v1/payments/${id}`)).status).toBe(403);
    expect((await call(dev, `/v1/receipts/${id}/verify`)).status).toBe(403);
  });

  it("leaves the agent's own receipt route alone", async () => {
    // A person's token is not an agent key: GET /v1/receipts/{id} still wants one.
    const id = await held(130_000n);
    expect((await call(a.ownerId, `/v1/receipts/${id}`)).status).toBe(401);
  });
});

describe("POST /v1/payments (the payments desk)", () => {
  async function prepare(
    user: string,
    body: unknown,
    key: string | null = randomUUID(),
    type = "application/json",
  ): Promise<Response> {
    return app.request("/v1/payments", {
      method: "POST",
      headers: {
        authorization: `Bearer ${await sign(user)}`,
        [v1.WORKSPACE_HEADER]: a.workspaceId,
        "content-type": type,
        ...(key === null ? {} : { "idempotency-key": key }),
      },
      body: JSON.stringify(body),
    });
  }
  const transfer = (minor: string, reason = "Invoice 81") => ({
    rail: "transfer",
    amount: { minor, currency: "NGN" },
    payeeId: a.payeeId,
    reason,
  });

  it("prepares a payment as the desk, and records who prepared it", async () => {
    const key = randomUUID();
    const res = await prepare(a.ownerId, transfer("120000"), key);
    expect(res.status).toBe(201);
    const detail = paymentDetailResponse.parse(await res.json());
    expect(detail.payment.preparedBy).toBe(a.ownerId);
    expect(detail.payment.agentName).toBe("Payments desk");
    expect(detail.payment.task).toBe("A person prepared this payment on the payments desk.");

    const row = await db.query<{ prepared_by: string; idempotency_key: string; desk: boolean }>(
      `select i.prepared_by, i.idempotency_key, g.is_desk as desk
         from spend_intents i join agents g on g.id = i.agent_id where i.id = $1`,
      [detail.payment.intentId],
    );
    expect(row.rows[0]).toEqual({
      prepared_by: a.ownerId,
      idempotency_key: `${a.ownerId}:${key}`,
      desk: true,
    });

    // The same key and body again: the same payment, never a second one.
    const again = await prepare(a.ownerId, transfer("120000"), key);
    expect(again.status).toBe(201);
    expect(again.headers.get("idempotent-replayed")).toBe("true");
    expect(paymentDetailResponse.parse(await again.json()).payment.intentId).toBe(
      detail.payment.intentId,
    );
    // The same key with another body is refused.
    const changed = await prepare(a.ownerId, transfer("130000"), key);
    expect(changed.status).toBe(422);
    expect((await code(changed)).code).toBe("idempotency_key_reused");
    // A payer with the same key makes a payment of their own.
    const payer = await memberOfA("payer");
    const theirs = await prepare(payer, transfer("120000"), key);
    expect(theirs.status).toBe(201);
    expect(paymentDetailResponse.parse(await theirs.json()).payment.intentId).not.toBe(
      detail.payment.intentId,
    );
  });

  it("is for owners and payers only", async () => {
    const people = [a.approverId, await memberOfA("developer"), await memberOfA("finance_viewer")];
    for (const person of people) {
      const res = await prepare(person, transfer("100000"));
      expect(res.status).toBe(403);
      expect((await code(res)).code).toBe("forbidden");
    }
  });

  it("checks the request before it reaches the engine", async () => {
    expect((await prepare(a.ownerId, transfer("100000"), null)).status).toBe(400);
    expect((await prepare(a.ownerId, transfer("100000"), "k".repeat(201))).status).toBe(400);
    expect((await prepare(a.ownerId, transfer("100000"), "k".repeat(200))).status).not.toBe(400);
    expect((await prepare(a.ownerId, transfer("100000"), randomUUID(), "text/plain")).status).toBe(
      415,
    );
    const noReason = { ...transfer("100000"), reason: undefined };
    expect((await prepare(a.ownerId, noReason)).status).toBe(400);
    const wrongCurrency = { ...transfer("100000"), amount: { minor: "100000", currency: "USD" } };
    expect((await prepare(a.ownerId, wrongCurrency)).status).toBe(400);
  });
});

describe("GET /v1/payments/summary (unit 38)", () => {
  const summary = async (user: string, query = "", ws: SeededWorkspace = a) => {
    const res = await call(user, `/v1/payments/summary${query}`, ws);
    expect(res.status).toBe(200);
    return v1.paymentsSummaryResponse.parse(await res.json());
  };
  const naira = (lines: { currency: string; count: number; total: { minor: string } }[]) => {
    const l = lines.find((x) => x.currency === "NGN");
    return { count: l?.count ?? 0, minor: BigInt(l?.total.minor ?? "0") };
  };
  async function move(id: string, ...steps: string[]) {
    for (const status of steps) {
      await db.query("update spend_intents set status = $1 where id = $2", [status, id]);
    }
  }

  it("adds this month's paid, what waits, what moves and what stopped, for this workspace only", async () => {
    const before = await summary(a.ownerId);
    const theirsBefore = await summary(b.ownerId, "", b);

    await move(await held(300_000n), "approved", "funding", "sending", "settled");
    await move(await held(200_000n), "approved", "funding", "sending", "confirming", "settled");
    await held(70_000n); // waits for a person
    await move(await held(40_000n), "approved", "funding", "sending"); // on its way
    await move(await held(10_000n), "rejected");

    const after = await summary(a.ownerId);
    expect(after.period).toBe("month");
    expect(after.timezone).toBe("Africa/Lagos");
    expect(after.from.endsWith("-01")).toBe(true);

    const paid = naira(after.paid);
    const paidBefore = naira(before.paid);
    expect(paid.count - paidBefore.count).toBe(2);
    expect(paid.minor - paidBefore.minor).toBe(500_000n);
    // Naira payments cost their own amount in naira.
    const line = after.paid.find((l) => l.currency === "NGN");
    expect(line?.nairaValue?.minor).toBe(line?.total.minor);

    expect(naira(after.now.waiting).count - naira(before.now.waiting).count).toBe(1);
    expect(naira(after.now.waiting).minor - naira(before.now.waiting).minor).toBe(70_000n);
    expect(naira(after.now.moving).count - naira(before.now.moving).count).toBe(1);
    expect(after.stopped - before.stopped).toBe(1);

    // The other workspace's figures did not move.
    expect(await summary(b.ownerId, "", b)).toEqual(theirsBefore);
  });

  it("gives this week from Monday to Sunday", async () => {
    const week = await summary(a.ownerId, "?period=week");
    expect(week.period).toBe("week");
    const from = new Date(`${week.from}T00:00:00Z`);
    expect(from.getUTCDay()).toBe(1);
    expect((Date.parse(week.to) - from.getTime()) / 86_400_000).toBe(6);
  });

  it("refuses developers and an unknown period", async () => {
    const dev = await memberOfA("developer");
    expect((await call(dev, "/v1/payments/summary")).status).toBe(403);
    expect((await call(a.ownerId, "/v1/payments/summary?period=year")).status).toBe(400);
  });
});

describe("GET /v1/payments?currency= (unit 38)", () => {
  it("keeps only payments in that currency", async () => {
    const usd = await list(a.ownerId, "?currency=USD");
    expect(usd.items.every((i) => i.amount.currency === "USD")).toBe(true);
    const ngn = await list(a.ownerId, "?currency=NGN");
    expect(ngn.items.length).toBeGreaterThan(0);
    expect(ngn.items.every((i) => i.amount.currency === "NGN")).toBe(true);
    expect((await call(a.ownerId, "/v1/payments?currency=EUR")).status).toBe(400);
  });
});
