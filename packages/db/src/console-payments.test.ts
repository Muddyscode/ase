/**
 * Migration 0045: payments in the console (screen 58). Counts and states for
 * everyone; one payment's amount and payee only with a reason the log keeps.
 */
import { randomUUID } from "node:crypto";
import type { PGlite, Transaction } from "@electric-sql/pglite";
import { beforeAll, describe, expect, it } from "vitest";
import { as, freshDatabase } from "./test-support/pglite";
import { seedWorkspace, type SeededWorkspace } from "./test-support/seed";

let db: PGlite;
let a: SeededWorkspace;
let b: SeededWorkspace;
let operator: string;

const app = { kind: "app" as const, workspaceId: null };
const run = <T>(sql: string, params: unknown[]) =>
  as(db, app, (tx: Transaction) => tx.query<T>(sql, params), true).then((r) => r.rows);

beforeAll(async () => {
  db = await freshDatabase();
  a = await seedWorkspace(db, "Kola Foods");
  b = await seedWorkspace(db, "Ada Stores");
  operator = randomUUID();
  await db.query("insert into auth.users (id) values ($1)", [operator]);
  await db.query("insert into operators (user_id) values ($1)", [operator]);
  for (const status of ["confirming", "needs_attention"]) {
    await db.query("update spend_intents set status = $1 where id = $2", [
      status,
      b.sendingIntentId,
    ]);
  }
});

describe("console payments (0045)", () => {
  it("refuses anyone who isn't an operator", async () => {
    for (const [sql, params] of [
      ["select * from app.console_payment_counts($1, now() - interval '1 day')", []],
      ["select * from app.console_payments($1, null, null, null, null, 10)", []],
      [
        "select * from app.console_open_payment($1, $2, 'A customer asked about it')",
        [a.transferIntentId],
      ],
    ] as const) {
      await expect(run(sql, [a.ownerId, ...params])).rejects.toThrow(/not an operator/);
    }
  });

  it("counts payments by stage for each workspace, the ones needing a look first", async () => {
    const rows = await run<Record<string, unknown>>(
      "select * from app.console_payment_counts($1, now() - interval '1 day')",
      [operator],
    );
    expect(rows).toEqual([
      expect.objectContaining({
        name: "Ada Stores",
        waiting: 2,
        moving: 0,
        needs_attention: 1,
      }),
      expect.objectContaining({ name: "Kola Foods", waiting: 2, moving: 1, needs_attention: 0 }),
    ]);
  });

  it("lists payments with no amount, no payee name and only the account's last 4", async () => {
    const rows = await run<Record<string, unknown>>(
      "select * from app.console_payments($1, $2, null, null, null, 10)",
      [operator, a.workspaceId],
    );
    expect(rows).toHaveLength(3);
    for (const row of rows) {
      expect(Object.keys(row).sort()).toEqual(
        [
          "account_last4",
          "created_ms",
          "id",
          "kind",
          "rail",
          "stage",
          "status",
          "workspace_id",
          "workspace_name",
        ].sort(),
      );
    }
    const transfer = rows.find((r) => r["id"] === a.transferIntentId);
    expect(transfer?.["account_last4"]).toMatch(/^\d{4}$/);
    const card = rows.find((r) => r["id"] === a.cardIntentId);
    expect(card?.["account_last4"]).toBeNull();
  });

  it("narrows by stage and pages newest first", async () => {
    const stuck = await run<{ id: string }>(
      "select * from app.console_payments($1, null, 'needs_attention', null, null, 10)",
      [operator],
    );
    expect(stuck.map((r) => r.id)).toEqual([b.sendingIntentId]);
    const [first] = await run<{ id: string; created_ms: string }>(
      "select * from app.console_payments($1, null, null, null, null, 1)",
      [operator],
    );
    const rest = await run<{ id: string }>(
      "select * from app.console_payments($1, null, null, $2, $3, 10)",
      [operator, first?.created_ms, first?.id],
    );
    expect(rest).toHaveLength(5);
    expect(rest.map((r) => r.id)).not.toContain(first?.id);
  });

  it("opens one payment only with a reason, and logs the look", async () => {
    await expect(
      run("select * from app.console_open_payment($1, $2, $3)", [
        operator,
        a.transferIntentId,
        "  look ",
      ]),
    ).rejects.toThrow(/say why/);
    await expect(
      run("select * from app.console_open_payment($1, $2, $3)", [
        operator,
        randomUUID(),
        "A customer asked about it",
      ]),
    ).rejects.toThrow(/no such payment/);
    const before = await run<{ n: number }>(
      "select count(*)::int as n from app.console_actions($1, null, null, 50)",
      [operator],
    );

    const [opened] = await run<Record<string, unknown>>(
      "select * from app.console_open_payment($1, $2, $3)",
      [operator, a.transferIntentId, " Kola Foods asked why order 4821 failed "],
    );
    expect(opened).toMatchObject({
      amount_minor: "350000",
      currency: "NGN",
      payee_label: "Rider: Emeka O.",
      verified_name: "EMEKA OKONKWO",
      bank_code: "058",
    });
    expect(opened?.["account_number"]).toMatch(/^\d{10}$/);

    const [log] = await run<{
      action: string;
      target_id: string;
      details: Record<string, unknown>;
    }>("select * from app.console_actions($1, null, null, 1)", [operator]);
    expect(log).toMatchObject({
      action: "open_payment",
      target_id: a.transferIntentId,
      details: { workspace_id: a.workspaceId, reason: "Kola Foods asked why order 4821 failed" },
    });
    const after = await run<{ n: number }>(
      "select count(*)::int as n from app.console_actions($1, null, null, 50)",
      [operator],
    );
    expect(after[0]?.n).toBe((before[0]?.n ?? 0) + 1);
  });

  it("opens a card payment with its merchant", async () => {
    const [card] = await run<Record<string, unknown>>(
      "select * from app.console_open_payment($1, $2, $3)",
      [operator, b.cardIntentId, "Checking a reported double charge"],
    );
    expect(card).toMatchObject({ amount_minor: "5000", currency: "USD", merchant: "openai.com" });
    expect(card?.["account_number"]).toBeNull();
  });
});
