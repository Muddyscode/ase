/**
 * Migration 0026: plans, the fee per payment and monthly invoices (ADR 0016
 * rules 32 to 38).
 */
import { randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import { beforeAll, describe, expect, it } from "vitest";
import { as, freshDatabase } from "./test-support/pglite";
import { seedWorkspace, type SeededWorkspace } from "./test-support/seed";

let db: PGlite;
let founder: SeededWorkspace;
let household: SeededWorkspace;
let sandbox: SeededWorkspace;
let viewer: string;
let operator: string;

const thisMonth = async () =>
  (
    await db.query<{ m: string }>(
      "select date_trunc('month', now() at time zone 'Africa/Lagos')::date::text as m",
    )
  ).rows[0]?.m ?? "";
const lastMonth = async () =>
  (
    await db.query<{ m: string }>(
      `select date_trunc('month', (now() at time zone 'Africa/Lagos') - interval '1 month')
         ::date::text as m`,
    )
  ).rows[0]?.m ?? "";

async function settle(intentId: string) {
  await db.query("update spend_intents set status = 'settled' where id = $1", [intentId]);
}

beforeAll(async () => {
  db = await freshDatabase();
  founder = await seedWorkspace(db, "Founder Co");
  household = await seedWorkspace(db, "The Okafors");
  sandbox = await seedWorkspace(db, "Sandbox");
  await db.query("update workspaces set audience = 'founder' where id = $1", [founder.workspaceId]);
  await db.query("update workspaces set audience = 'household' where id = $1", [
    household.workspaceId,
  ]);
  await db.query(
    `update workspaces set kind = 'sandbox', sandbox_status = 'active', daily_intent_limit = 50,
       audience = 'business' where id = $1`,
    [sandbox.workspaceId],
  );
  viewer = randomUUID();
  operator = randomUUID();
  await db.query("insert into auth.users (id) values ($1), ($2)", [viewer, operator]);
  await db.query(
    "insert into members (workspace_id, user_id, role) values ($1, $2, 'finance_viewer')",
    [founder.workspaceId, viewer],
  );
  await db.query("insert into operators (user_id) values ($1)", [operator]);
});

describe("when a payment was paid", () => {
  it("is written once, when it first settles, and never by hand", async () => {
    const before = await db.query<{ settled_at: string | null }>(
      "select settled_at from spend_intents where id = $1",
      [founder.sendingIntentId],
    );
    expect(before.rows[0]?.settled_at).toBeNull();
    await settle(founder.sendingIntentId);
    const after = await db.query<{ settled_at: string | null }>(
      "select settled_at from spend_intents where id = $1",
      [founder.sendingIntentId],
    );
    expect(after.rows[0]?.settled_at).not.toBeNull();
    await db.query("update spend_intents set settled_at = '2000-01-01' where id = $1", [
      founder.sendingIntentId,
    ]);
    const kept = await db.query<{ settled_at: string }>(
      "select settled_at from spend_intents where id = $1",
      [founder.sendingIntentId],
    );
    expect(kept.rows[0]?.settled_at).toEqual(after.rows[0]?.settled_at);
  });

  it("is kept through a problem and a second settle", async () => {
    await db.query("update spend_intents set status = 'needs_attention' where id = $1", [
      founder.sendingIntentId,
    ]);
    const first = await db.query<{ settled_at: string }>(
      "select settled_at from spend_intents where id = $1",
      [founder.sendingIntentId],
    );
    await settle(founder.sendingIntentId);
    const second = await db.query<{ settled_at: string }>(
      "select settled_at from spend_intents where id = $1",
      [founder.sendingIntentId],
    );
    expect(second.rows[0]?.settled_at).toEqual(first.rows[0]?.settled_at);
  });

  it("does not loosen the rule that nothing else on a payment changes", async () => {
    await expect(
      db.query("update spend_intents set amount_minor = 1 where id = $1", [founder.cardIntentId]),
    ).rejects.toThrow(/only status changes/);
  });
});

describe("plans", () => {
  it("start from the drafts: ₦0, ₦15,000 and ₦45,000 a month, ₦50 a payment", async () => {
    const plans = await as(
      db,
      { kind: "anon" },
      async (tx) =>
        (
          await tx.query<{ audience: string; monthly: string; fee: string }>(
            `select audience, monthly_price_minor::text as monthly,
             per_payment_fee_minor::text as fee from plans order by monthly_price_minor`,
          )
        ).rows,
    );
    expect(plans).toEqual([
      { audience: "household", monthly: "0", fee: "5000" },
      { audience: "founder", monthly: "1500000", fee: "5000" },
      { audience: "business", monthly: "4500000", fee: "5000" },
    ]);
  });

  it("change only through an operator, with a reason, and every change is kept", async () => {
    await expect(
      as(db, { kind: "app", workspaceId: founder.workspaceId }, (tx) =>
        tx.query("update plans set monthly_price_minor = 1 where audience = 'founder'"),
      ),
    ).rejects.toThrow(/permission denied/);
    await expect(
      db.query("select app.admin_set_plan($1, 'founder', 1600000, 5000, 'x')", [viewer]),
    ).rejects.toThrow(/not an operator/);
    await expect(
      db.query("select app.admin_set_plan($1, 'founder', 1600000, 5000, ' ')", [operator]),
    ).rejects.toThrow(/reason is required/);
    await expect(
      db.query("select app.admin_set_plan($1, 'founder', -1, 5000, 'Oops')", [operator]),
    ).rejects.toThrow(/check constraint/);

    await db.query("select app.admin_set_plan($1, 'business', 5000000, 5000, 'New price')", [
      operator,
    ]);
    const changes = await db.query<{ before: string; after: string }>(
      `select monthly_price_minor_before::text as before, monthly_price_minor_after::text as after
       from plan_changes where audience = 'business'`,
    );
    expect(changes.rows).toEqual([{ before: "4500000", after: "5000000" }]);
    const logged = await db.query("select 1 from admin_actions where action = 'set_plan'");
    expect(logged.rows).toHaveLength(1);
    await expect(db.query("delete from plan_changes")).rejects.toThrow(/not allowed/);
    await expect(db.query("delete from plans where audience = 'business'")).rejects.toThrow(
      /not allowed/,
    );
  });
});

describe("monthly invoices", () => {
  it("bill the plan plus ₦50 for each payment paid that month, live workspaces only", async () => {
    const period = await thisMonth();
    await settle(household.sendingIntentId);
    await settle(sandbox.sendingIntentId);
    const made = await db.query<{ n: number }>("select app.make_invoices($1::date) as n", [period]);
    expect(made.rows[0]?.n).toBe(2);
    const rows = await db.query<{
      workspace_id: string;
      plan_audience: string;
      settled_payments: number;
      fees: string;
      total: string;
      status: string;
    }>(
      `select workspace_id, plan_audience, settled_payments, fees_minor::text as fees,
         total_minor::text as total, status
       from invoices where period = $1::date order by total_minor desc`,
      [period],
    );
    expect(rows.rows).toEqual([
      {
        workspace_id: founder.workspaceId,
        plan_audience: "founder",
        settled_payments: 1,
        fees: "5000",
        total: "1505000",
        status: "draft",
      },
      {
        workspace_id: household.workspaceId,
        plan_audience: "household",
        settled_payments: 1,
        fees: "5000",
        total: "5000",
        status: "draft",
      },
    ]);
    expect(
      (await db.query<{ n: number }>("select app.make_invoices($1::date) as n", [period])).rows[0]
        ?.n,
    ).toBe(0);
  });

  it("skip a month that comes to nothing, and count only that month's payments", async () => {
    const period = await lastMonth();
    await db.query("select app.make_invoices($1::date)", [period]);
    const rows = await db.query<{ workspace_id: string; settled_payments: number }>(
      "select workspace_id, settled_payments from invoices where period = $1::date",
      [period],
    );
    expect(rows.rows).toEqual([{ workspace_id: founder.workspaceId, settled_payments: 0 }]);
    await expect(db.query("select app.make_invoices('2026-12-15')")).rejects.toThrow(
      /first day of a month/,
    );
  });

  it("count the whole Lagos month, to its last minute (0054)", async () => {
    const settledAt = async (id: string, at: string) => {
      await db.exec("set session_replication_role = replica");
      try {
        await db.query(
          "update spend_intents set status = 'settled', settled_at = $2 where id = $1",
          [id, at],
        );
      } finally {
        await db.exec("set session_replication_role = origin");
      }
    };
    const shop = await seedWorkspace(db, "March Shop");
    await db.query("update workspaces set audience = 'household' where id = $1", [
      shop.workspaceId,
    ]);
    await settledAt(shop.sendingIntentId, "2026-03-31 23:59:00+01");
    await settledAt(shop.transferIntentId, "2026-04-01 00:00:00+01");
    for (const period of ["2026-03-01", "2026-04-01"]) {
      await db.query("select app.make_invoices($1::date)", [period]);
      const { rows } = await db.query(
        "select settled_payments from invoices where workspace_id = $1 and period = $2::date",
        [shop.workspaceId, period],
      );
      expect(rows).toEqual([{ settled_payments: 1 }]);
    }
  });

  it("move only forward, and keep their numbers", async () => {
    const period = await thisMonth();
    const inFounder = <T>(sql: string, params: unknown[] = []) =>
      as(
        db,
        { kind: "app", workspaceId: founder.workspaceId },
        async (tx) => (await tx.query<T>(sql, params)).rows,
        true,
      );
    await expect(
      inFounder("update invoices set status = 'paid' where period = $1::date", [period]),
    ).rejects.toThrow(/cannot go from draft to paid/);
    await inFounder("update invoices set status = 'issued' where period = $1::date", [period]);
    await inFounder("update invoices set status = 'paid' where period = $1::date", [period]);
    const paid = await db.query<{ issued_at: string | null; paid_at: string | null }>(
      "select issued_at, paid_at from invoices where workspace_id = $1 and period = $2::date",
      [founder.workspaceId, period],
    );
    expect(paid.rows[0]?.issued_at).not.toBeNull();
    expect(paid.rows[0]?.paid_at).not.toBeNull();
    await expect(
      inFounder("update invoices set status = 'void' where period = $1::date", [period]),
    ).rejects.toThrow(/cannot go from paid to void/);
    await expect(
      inFounder("update invoices set total_minor = 1 where period = $1::date", [period]),
    ).rejects.toThrow(/permission denied/);
    await expect(db.query("delete from invoices")).rejects.toThrow(/not allowed/);
  });

  it("are seen by owners and finance viewers, not by approvers or other workspaces", async () => {
    const seen = (userId: string) =>
      as(
        db,
        { kind: "member", userId },
        async (tx) =>
          (await tx.query<{ workspace_id: string }>("select workspace_id from invoices")).rows,
      );
    expect((await seen(founder.ownerId)).every((r) => r.workspace_id === founder.workspaceId)).toBe(
      true,
    );
    expect((await seen(founder.ownerId)).length).toBeGreaterThan(0);
    expect((await seen(viewer)).length).toBeGreaterThan(0);
    expect(await seen(founder.approverId)).toEqual([]);
    expect(
      await as(
        db,
        { kind: "app", workspaceId: household.workspaceId },
        async (tx) =>
          (await tx.query<{ workspace_id: string }>("select workspace_id from invoices")).rows,
      ),
    ).toEqual([{ workspace_id: household.workspaceId }]);
  });
});
