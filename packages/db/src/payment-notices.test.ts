/**
 * Migration 0040: notices written when a payment needs someone (ADR 0016
 * rule 30). The 18:00 summary is covered in notifications.test.ts.
 */
import { randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import { beforeAll, describe, expect, it } from "vitest";
import { as, freshDatabase } from "./test-support/pglite";
import { seedWorkspace, type SeededWorkspace } from "./test-support/seed";

let db: PGlite;
let a: SeededWorkspace;
let smallApprover: string;
let payer: string;
let secondOwner: string;

const MILLION = 1_000_000 * 100; // kobo

async function person(role: string, limit: number | null) {
  const id = randomUUID();
  await db.query("insert into auth.users (id) values ($1)", [id]);
  await db.query(
    "insert into members (workspace_id, user_id, role, approval_limit_minor) values ($1, $2, $3, $4)",
    [a.workspaceId, id, role, limit],
  );
  return id;
}

async function desk(): Promise<{ agentId: string; mandateId: string }> {
  const rows = await db.query<{ agent_id: string; mandate_id: string }>(
    `select a.id as agent_id, m.id as mandate_id from agents a
     join mandates m on m.agent_id = a.id and m.currency = 'NGN'
     where a.workspace_id = $1 and a.is_desk`,
    [a.workspaceId],
  );
  const row = rows.rows[0];
  if (!row) throw new Error("the workspace has no payments desk");
  return { agentId: row.agent_id, mandateId: row.mandate_id };
}

async function nairaIntent(amountMinor: number, preparedBy: string | null, task = "Pay supplier") {
  const id = randomUUID();
  const by = preparedBy === null ? { agentId: a.agentId, mandateId: a.ngnMandateId } : await desk();
  await as(
    db,
    { kind: "app", workspaceId: a.workspaceId },
    (tx) =>
      tx.query(
        `insert into spend_intents (id, workspace_id, agent_id, mandate_id, idempotency_key,
           request_hash, rail, amount_minor, currency, payee_id, task, reason, prepared_by)
         values ($1, $2, $3, $4, $5, $6, 'transfer', $7, 'NGN', $8, $9, 'Invoice', $10)`,
        [
          id,
          a.workspaceId,
          by.agentId,
          by.mandateId,
          randomUUID(),
          "f".repeat(64),
          amountMinor,
          a.payeeId,
          task,
          preparedBy,
        ],
      ),
    true,
  );
  return id;
}

async function dollarIntent(cents: number) {
  const id = randomUUID();
  await db.query(
    `insert into spend_intents (id, workspace_id, agent_id, mandate_id, idempotency_key,
       request_hash, rail, amount_minor, currency, merchant, task, reason)
     values ($1, $2, $3, $4, $5, $6, 'card', $7, 'USD', 'openai.com', 'Credits', 'Top up')`,
    [id, a.workspaceId, a.agentId, a.usdMandateId, randomUUID(), "e".repeat(64), cents],
  );
  return id;
}

const move = async (id: string, ...statuses: string[]) => {
  for (const status of statuses) {
    await db.query("update spend_intents set status = $1 where id = $2", [status, id]);
  }
};

const noticesFor = async (intentId: string) =>
  (
    await db.query<{ user_id: string; kind: string; title: string; body: string }>(
      "select user_id, kind, title, body from notifications where intent_id = $1 order by title, user_id",
      [intentId],
    )
  ).rows;

const who = (rows: { user_id: string }[]) => rows.map((r) => r.user_id).sort();

beforeAll(async () => {
  db = await freshDatabase();
  a = await seedWorkspace(db, "Payment notices");
  smallApprover = await person("approver", 1 * MILLION);
  payer = await person("payer", null);
  secondOwner = await person("owner", null);
});

describe("a payment waiting for approval", () => {
  it("tells the owners and every approver whose limit covers it, not the payer", async () => {
    const id = await nairaIntent(350000, null);
    await move(id, "evaluating", "awaiting_approval");
    const rows = await noticesFor(id);
    expect(who(rows)).toEqual([a.ownerId, a.approverId, smallApprover, secondOwner].sort());
    expect(rows.every((r) => r.kind === "approval_waiting")).toBe(true);
    expect(rows[0]?.title).toBe("A payment is waiting for your approval");
    expect(rows[0]?.body).toBe("₦3,500.00 to Rider: Emeka O.: Pay supplier.");
  });

  it("leaves out approvers whose limit is below it", async () => {
    const id = await nairaIntent(2 * MILLION, null);
    await move(id, "evaluating", "awaiting_approval");
    expect(who(await noticesFor(id))).toEqual([a.ownerId, a.approverId, secondOwner].sort());
  });

  it("never tells the person who prepared it", async () => {
    const id = await nairaIntent(350000, secondOwner);
    await move(id, "evaluating", "awaiting_approval");
    expect(who(await noticesFor(id))).toEqual([a.ownerId, a.approverId, smallApprover].sort());
  });

  it("goes to owners only above the single-approver maximum, then approvers for step two", async () => {
    // The seeded ladder allows one approval up to ₦5,000,000.
    const id = await nairaIntent(6 * MILLION, null);
    await db.query("update members set approval_limit_minor = $1 where user_id = $2", [
      10 * MILLION,
      a.approverId,
    ]);
    await move(id, "evaluating", "awaiting_approval");
    expect(who(await noticesFor(id))).toEqual([a.ownerId, secondOwner].sort());

    await as(
      db,
      { kind: "app", workspaceId: a.workspaceId },
      (tx) =>
        tx.query(
          `insert into approvals (workspace_id, intent_id, user_id, step, answer, signed_in_at)
           values ($1, $2, $3, 1, 'approve', now() - interval '1 minute')`,
          [a.workspaceId, id, a.ownerId],
        ),
      true,
    );
    const second = (await noticesFor(id)).filter(
      (r) => r.title === "A payment needs the second approval",
    );
    // The approver whose limit covers it and the other owner; not the owner who answered.
    expect(who(second)).toEqual([a.approverId, secondOwner].sort());
    expect(second[0]?.body).toContain("An owner approved it first.");
    await db.query("update members set approval_limit_minor = $1 where user_id = $2", [
      500000000,
      a.approverId,
    ]);
  });

  it("tells every owner and approver about a dollar payment whose price is not locked yet", async () => {
    const id = await dollarIntent(5000);
    await move(id, "evaluating", "awaiting_approval");
    const rows = await noticesFor(id);
    expect(who(rows)).toEqual([a.ownerId, a.approverId, smallApprover, secondOwner].sort());
    expect(rows[0]?.body).toBe("$50.00 to openai.com: Credits.");
  });

  it("writes nothing when a status is written again unchanged", async () => {
    const id = await nairaIntent(350000, null);
    await move(id, "evaluating", "awaiting_approval");
    const before = (await noticesFor(id)).length;
    await move(id, "awaiting_approval");
    expect((await noticesFor(id)).length).toBe(before);
  });

  it("keeps web addresses out of the notice, so the payment still moves", async () => {
    const id = await nairaIntent(350000, null, "Pay https://evil.example/x and www.site.ng now");
    await move(id, "evaluating", "awaiting_approval");
    const body = (await noticesFor(id))[0]?.body ?? "";
    expect(body).toBe("₦3,500.00 to Rider: Emeka O.: Pay (a web address) and (a web address) now.");
  });

  it("honours a person's choice to switch approval notices off", async () => {
    await as(
      db,
      { kind: "member", userId: secondOwner },
      (tx) =>
        tx.query(
          `insert into notification_preferences (workspace_id, user_id, approvals_waiting)
           values ($1, $2, false)`,
          [a.workspaceId, secondOwner],
        ),
      true,
    );
    const id = await nairaIntent(350000, null);
    await move(id, "evaluating", "awaiting_approval");
    expect(who(await noticesFor(id))).not.toContain(secondOwner);
  });
});

describe("a payment with a problem", () => {
  it("tells the owners and whoever prepared it when the rules stop it", async () => {
    const id = await nairaIntent(350000, payer);
    await move(id, "evaluating", "blocked");
    const rows = await noticesFor(id);
    expect(rows.every((r) => r.kind === "payment_problem")).toBe(true);
    expect(who(rows)).toContain(a.ownerId);
    expect(who(rows)).toContain(payer);
    expect(who(rows)).not.toContain(a.approverId);
    expect(rows[0]?.title).toBe("Your rules stopped a payment");
    expect(rows[0]?.body).toBe("₦3,500.00 to Rider: Emeka O.: Pay supplier. It did not go out.");
  });

  it("tells the owners when a payment fails or needs a look", async () => {
    const failed = await nairaIntent(350000, null);
    await move(failed, "evaluating", "approved", "funding", "sending", "failed");
    const failedRows = (await noticesFor(failed)).filter((r) => r.kind === "payment_problem");
    expect(failedRows[0]?.title).toBe("A payment failed");
    expect(who(failedRows)).toContain(a.ownerId);

    const unsure = await nairaIntent(350000, null);
    await move(
      unsure,
      "evaluating",
      "approved",
      "funding",
      "sending",
      "confirming",
      "needs_attention",
    );
    const unsureRows = (await noticesFor(unsure)).filter((r) => r.kind === "payment_problem");
    expect(unsureRows[0]?.title).toBe("A payment needs a look");
  });
});
