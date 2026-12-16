/**
 * Migration 0023: approvals and payments a person prepares (ADR 0016 rules
 * 7, 8, 11, 18 and 19; ADR 0017).
 */
import { randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import { beforeAll, describe, expect, it } from "vitest";
import { as, freshDatabase } from "./test-support/pglite";
import { seedWorkspace, type SeededWorkspace } from "./test-support/seed";

let db: PGlite;
let a: SeededWorkspace;
let b: SeededWorkspace;
let payer: string;
let bigApprover: string;
let viewer: string;

const NAIRA = 100; // kobo
const MILLION = 1_000_000 * NAIRA;
// ₦1,600 a dollar, in kobo per dollar times 1,000,000.
const RATE_MICRO = 1600 * 100 * 1_000_000;

async function person(ws: SeededWorkspace, role: string, limit: number | null) {
  const id = randomUUID();
  await db.query("insert into auth.users (id) values ($1)", [id]);
  await db.query(
    "insert into members (workspace_id, user_id, role, approval_limit_minor) values ($1, $2, $3, $4)",
    [ws.workspaceId, id, role, limit],
  );
  return id;
}

const awaiting = async (id: string) => {
  for (const status of ["evaluating", "awaiting_approval"]) {
    await db.query("update spend_intents set status = $1 where id = $2", [status, id]);
  }
  return id;
};

// A payment a person prepares goes through the workspace's payments desk (0028).
async function desk(ws: SeededWorkspace): Promise<{ agentId: string; mandateId: string }> {
  const rows = await db.query<{ agent_id: string; mandate_id: string }>(
    `select a.id as agent_id, m.id as mandate_id from agents a
     join mandates m on m.agent_id = a.id and m.currency = 'NGN'
     where a.workspace_id = $1 and a.is_desk`,
    [ws.workspaceId],
  );
  const row = rows.rows[0];
  if (!row) throw new Error("the workspace has no payments desk");
  return { agentId: row.agent_id, mandateId: row.mandate_id };
}

async function nairaIntent(ws: SeededWorkspace, amountMinor: number, preparedBy: string | null) {
  const id = randomUUID();
  const by =
    preparedBy === null ? { agentId: ws.agentId, mandateId: ws.ngnMandateId } : await desk(ws);
  await as(
    db,
    { kind: "app", workspaceId: ws.workspaceId },
    (tx) =>
      tx.query(
        `insert into spend_intents (id, workspace_id, agent_id, mandate_id, idempotency_key,
           request_hash, rail, amount_minor, currency, payee_id, task, reason, prepared_by)
         values ($1, $2, $3, $4, $5, $6, 'transfer', $7, 'NGN', $8, 'Pay supplier', 'Invoice', $9)`,
        [
          id,
          ws.workspaceId,
          by.agentId,
          by.mandateId,
          randomUUID(),
          "f".repeat(64),
          amountMinor,
          ws.payeeId,
          preparedBy,
        ],
      ),
    true,
  );
  return awaiting(id);
}

async function dollarIntent(ws: SeededWorkspace, cents: number, lock: boolean) {
  const id = randomUUID();
  await db.query(
    `insert into spend_intents (id, workspace_id, agent_id, mandate_id, idempotency_key,
       request_hash, rail, amount_minor, currency, merchant, task, reason)
     values ($1, $2, $3, $4, $5, $6, 'card', $7, 'USD', 'openai.com', 'Credits', 'Top up')`,
    [id, ws.workspaceId, ws.agentId, ws.usdMandateId, randomUUID(), "e".repeat(64), cents],
  );
  await awaiting(id);
  const quote = randomUUID();
  await db.query(
    `insert into fx_quotes (id, workspace_id, intent_id, rate_micro, sell_minor, buy_minor,
       source, rate_as_of, expires_at)
     values ($1, $2, $3, $4::bigint, ceil($5::numeric * $4::bigint / 100000000), $5::bigint, 'mock', now(),
       now() + interval '60 seconds')`,
    [quote, ws.workspaceId, id, RATE_MICRO, cents],
  );
  if (lock) await db.query("update fx_quotes set locked_at = now() where id = $1", [quote]);
  return id;
}

interface Answer {
  intent: string;
  user: string;
  step?: 1 | 2;
  answer?: "approve" | "decline";
  signedInAgo?: string;
  reason?: string | null;
  workspace?: SeededWorkspace;
}

const answer = ({
  intent,
  user,
  step = 1,
  answer = "approve",
  signedInAgo = "1 minute",
  reason = null,
  workspace = a,
}: Answer) =>
  as(
    db,
    { kind: "app", workspaceId: workspace.workspaceId },
    (tx) =>
      tx.query(
        `insert into approvals (workspace_id, intent_id, user_id, step, answer, reason, signed_in_at)
         values ($1, $2, $3, $4, $5, $6, now() - $7::interval)`,
        [workspace.workspaceId, intent, user, step, answer, reason, signedInAgo],
      ),
    true,
  );

beforeAll(async () => {
  db = await freshDatabase();
  a = await seedWorkspace(db, "Approvals A");
  b = await seedWorkspace(db, "Approvals B");
  payer = await person(a, "payer", null);
  bigApprover = await person(a, "approver", 20 * MILLION);
  viewer = await person(a, "finance_viewer", null);
});

describe("who prepared a payment", () => {
  it("is the agent unless a person is named", async () => {
    const id = await nairaIntent(a, 100_000 * NAIRA, null);
    const rows = await db.query<{ prepared_by: string | null }>(
      "select prepared_by from spend_intents where id = $1",
      [id],
    );
    expect(rows.rows).toEqual([{ prepared_by: null }]);
  });

  it("can be a payer, approver or owner of the workspace", async () => {
    await expect(nairaIntent(a, 100_000 * NAIRA, payer)).resolves.toBeTypeOf("string");
    await expect(nairaIntent(a, 100_000 * NAIRA, a.approverId)).resolves.toBeTypeOf("string");
  });

  it("cannot be a finance viewer or someone outside the workspace", async () => {
    await expect(nairaIntent(a, 100_000 * NAIRA, viewer)).rejects.toThrow(
      /only an owner, approver or payer/,
    );
    await expect(nairaIntent(a, 100_000 * NAIRA, b.ownerId)).rejects.toThrow(
      /only an owner, approver or payer/,
    );
  });

  it("never changes", async () => {
    const id = await nairaIntent(a, 100_000 * NAIRA, payer);
    await expect(
      db.query("update spend_intents set prepared_by = null where id = $1", [id]),
    ).rejects.toThrow(/immutable/);
  });
});

describe("one approval up to the single-approver maximum", () => {
  it("is enough from an approver whose limit covers the payment", async () => {
    const id = await nairaIntent(a, 2 * MILLION, null);
    await answer({ intent: id, user: a.approverId });
    const rows = await db.query("select step, answer from approvals where intent_id = $1", [id]);
    expect(rows.rows).toEqual([{ step: 1, answer: "approve" }]);
  });

  it("is refused above the approver's limit", async () => {
    const small = await person(a, "approver", 1 * MILLION);
    const id = await nairaIntent(a, 2 * MILLION, null);
    await expect(answer({ intent: id, user: small })).rejects.toThrow(/above your approval limit/);
  });

  it("has no second step", async () => {
    const id = await nairaIntent(a, 2 * MILLION, null);
    await answer({ intent: id, user: a.approverId });
    await expect(answer({ intent: id, user: a.ownerId, step: 2 })).rejects.toThrow(
      /needs one approval only/,
    );
  });

  it("is never given by the person who prepared it", async () => {
    const id = await nairaIntent(a, 2 * MILLION, a.approverId);
    await expect(answer({ intent: id, user: a.approverId })).rejects.toThrow(
      /nobody approves a payment they prepared/,
    );
    await expect(answer({ intent: id, user: a.ownerId })).resolves.toBeDefined();
  });

  it("comes from an owner or approver only", async () => {
    const id = await nairaIntent(a, 100_000 * NAIRA, null);
    await expect(answer({ intent: id, user: payer })).rejects.toThrow(/only an owner or approver/);
    await expect(answer({ intent: id, user: viewer })).rejects.toThrow(/only an owner or approver/);
    await expect(answer({ intent: id, user: b.ownerId })).rejects.toThrow(
      /only an owner or approver/,
    );
  });

  it("is one answer per person and per step", async () => {
    const id = await nairaIntent(a, 100_000 * NAIRA, null);
    await answer({ intent: id, user: a.approverId });
    await expect(answer({ intent: id, user: a.approverId })).rejects.toThrow(/duplicate key/);
    await expect(answer({ intent: id, user: a.ownerId })).rejects.toThrow(/duplicate key/);
  });
});

describe("above the single-approver maximum", () => {
  it("needs the owner first, then a second person", async () => {
    const id = await nairaIntent(a, 8 * MILLION, null);
    await expect(answer({ intent: id, user: bigApprover })).rejects.toThrow(
      /the owner approves first/,
    );
    await expect(answer({ intent: id, user: bigApprover, step: 2 })).rejects.toThrow(
      /step 2 comes after the owner approves/,
    );
    await answer({ intent: id, user: a.ownerId });
    await answer({ intent: id, user: bigApprover, step: 2 });
    const rows = await db.query(
      "select step, answer from approvals where intent_id = $1 order by step",
      [id],
    );
    expect(rows.rows).toEqual([
      { step: 1, answer: "approve" },
      { step: 2, answer: "approve" },
    ]);
  });

  it("refuses a second approver whose limit does not cover it", async () => {
    const id = await nairaIntent(a, 8 * MILLION, null);
    await answer({ intent: id, user: a.ownerId });
    await expect(answer({ intent: id, user: a.approverId, step: 2 })).rejects.toThrow(
      /above your approval limit/,
    );
  });

  it("refuses the owner twice", async () => {
    const id = await nairaIntent(a, 8 * MILLION, null);
    await answer({ intent: id, user: a.ownerId });
    await expect(answer({ intent: id, user: a.ownerId, step: 2 })).rejects.toThrow(/duplicate key/);
  });

  it("follows the workspace's ladder", async () => {
    const id = await nairaIntent(b, 3 * MILLION, null);
    await as(
      db,
      { kind: "app", workspaceId: b.workspaceId },
      (tx) =>
        tx.query(
          `insert into approval_ladders (workspace_id, version, single_approver_max_minor, created_by)
           values ($1, 2, $2, $3)`,
          [b.workspaceId, 2 * MILLION, b.ownerId],
        ),
      true,
    );
    await expect(answer({ intent: id, user: b.approverId, workspace: b })).rejects.toThrow(
      /the owner approves first/,
    );
  });
});

describe("a fresh sign-in", () => {
  it("is needed to approve above ₦5,000,000", async () => {
    const id = await nairaIntent(a, 8 * MILLION, null);
    await expect(
      answer({ intent: id, user: a.ownerId, signedInAgo: "16 minutes" }),
    ).rejects.toThrow(/sign in again/);
    await expect(
      answer({ intent: id, user: a.ownerId, signedInAgo: "14 minutes" }),
    ).resolves.toBeDefined();
  });

  it("is not needed at or below ₦5,000,000", async () => {
    const id = await nairaIntent(a, 5 * MILLION, null);
    await expect(
      answer({ intent: id, user: a.approverId, signedInAgo: "3 hours" }),
    ).resolves.toBeDefined();
  });

  it("cannot be later than the answer", async () => {
    const id = await nairaIntent(a, 100_000 * NAIRA, null);
    await expect(answer({ intent: id, user: a.ownerId, signedInAgo: "-1 minute" })).rejects.toThrow(
      /check constraint/,
    );
  });
});

describe("declining", () => {
  it("needs no reason, takes one, and ends the answers", async () => {
    const id = await nairaIntent(a, 100_000 * NAIRA, null);
    await answer({ intent: id, user: a.approverId, answer: "decline" });
    await expect(answer({ intent: id, user: a.ownerId, step: 2 })).rejects.toThrow(/was declined/);
    const other = await nairaIntent(a, 100_000 * NAIRA, null);
    await answer({ intent: other, user: a.ownerId, answer: "decline", reason: "Wrong supplier" });
  });

  it("is allowed above the person's limit", async () => {
    const id = await nairaIntent(a, 8 * MILLION, null);
    await answer({ intent: id, user: a.ownerId });
    await expect(
      answer({ intent: id, user: a.approverId, step: 2, answer: "decline" }),
    ).resolves.toBeDefined();
  });
});

describe("dollar payments", () => {
  it("are judged in naira at the locked quote", async () => {
    // $4,000 at ₦1,600 is ₦6,400,000: above one approver's maximum.
    const id = await dollarIntent(a, 400_000, true);
    await expect(answer({ intent: id, user: a.approverId })).rejects.toThrow(
      /the owner approves first/,
    );
    const small = await dollarIntent(a, 10_000, true);
    await expect(answer({ intent: small, user: a.approverId })).resolves.toBeDefined();
  });

  it("cannot be approved before the price is locked", async () => {
    const id = await dollarIntent(a, 10_000, false);
    await expect(answer({ intent: id, user: a.approverId })).rejects.toThrow(/lock the price/);
  });
});

describe("answers", () => {
  it("only reach a payment that is waiting for approval", async () => {
    await expect(answer({ intent: a.transferIntentId, user: a.approverId })).rejects.toThrow(
      /not waiting for approval/,
    );
  });

  it("cannot reach another workspace's payment", async () => {
    const id = await nairaIntent(b, 100_000 * NAIRA, null);
    await expect(answer({ intent: id, user: a.approverId })).rejects.toThrow(
      /no such payment in this workspace/,
    );
  });

  it("are written by the API, read by members, and never changed", async () => {
    await expect(
      as(db, { kind: "member", userId: a.ownerId }, (tx) =>
        tx.query(
          `insert into approvals (workspace_id, intent_id, user_id, step, answer, signed_in_at)
           values ($1, $2, $3, 1, 'approve', now())`,
          [a.workspaceId, a.transferIntentId, a.ownerId],
        ),
      ),
    ).rejects.toThrow(/permission denied/);
    const seen = await as(
      db,
      { kind: "member", userId: b.approverId },
      async (tx) => (await tx.query("select workspace_id from approvals")).rows,
    );
    expect(seen.every((r) => (r as { workspace_id: string }).workspace_id === b.workspaceId)).toBe(
      true,
    );
    await expect(db.query("update approvals set reason = 'x'")).rejects.toThrow();
    await expect(db.query("delete from approvals")).rejects.toThrow();
  });
});
