/**
 * Migration 0015 (ADR 0010, section 2.9): webhooks stored once, effects on
 * money recorded once, and the new intent moves.
 */
import type { PGlite, Transaction } from "@electric-sql/pglite";
import { randomUUID } from "node:crypto";
import { beforeAll, describe, expect, it } from "vitest";
import { as, freshDatabase, type Actor } from "./test-support/pglite";
import { seedWorkspace, type SeededWorkspace } from "./test-support/seed";

let db: PGlite;
let a: SeededWorkspace;
let b: SeededWorkspace;

beforeAll(async () => {
  db = await freshDatabase();
  a = await seedWorkspace(db, "Workspace A");
  b = await seedWorkspace(db, "Workspace B");
  ref = `${a.sendingIntentId}:9`;
  // The seeded attempt is unknown; a transfer gets a new attempt only after a certain failure.
  await db.query("update rail_attempts set status = 'failed' where id = $1", [a.attemptId]);
  await db.query(
    `insert into rail_attempts (workspace_id, intent_id, rail, provider_id, attempt_no,
       idempotency_key, status)
     values ($1, $2, 'transfer', 'mock-transfer', 9, $3, 'failed')`,
    [a.workspaceId, a.sendingIntentId, ref],
  );
});

/** Our reference for an attempt in workspace A. */
let ref: string;

const app = (ws: SeededWorkspace | null = a): Actor => ({
  kind: "app",
  workspaceId: ws === null ? null : ws.workspaceId,
});

async function attempt(actor: Actor, fn: (tx: Transaction) => Promise<unknown>) {
  const rollback = new Error("rollback");
  try {
    await as(db, actor, async (tx) => {
      await fn(tx);
      throw rollback;
    });
  } catch (error) {
    if (error === rollback) return null;
    return (error as Error).message;
  }
  return null;
}

interface Recorded {
  id: string;
  is_new: boolean;
  workspace_id: string | null;
}

const record = (
  tx: Transaction,
  eventKey: string,
  reference: string | null,
  kind: string | null = "payout_update",
  provider = "mock-transfer",
  rail = "transfer",
  cardRef: string | null = null,
) =>
  tx
    .query<Recorded>(
      `select * from app.record_webhook($1, $2, $3, $4, $5, $6, null, null, '{"x":1}')`,
      [provider, rail, eventKey, kind, reference, cardRef],
    )
    .then((r) => r.rows[0] as Recorded);

const jobsFor = (tx: Transaction, webhookId: string) =>
  tx
    .query<{ n: number }>(
      `select count(*)::int as n from outbox
       where kind = 'apply_webhook' and payload ->> 'webhook_id' = $1`,
      [webhookId],
    )
    .then((r) => r.rows[0]?.n ?? 0);

describe("webhook intake", () => {
  it("stores an event once and queues its work only the first time", async () => {
    expect(
      await attempt(app(null), async (tx) => {
        const first = await record(tx, "evt-once", ref);
        const again = await record(tx, "evt-once", ref);
        expect(first.is_new).toBe(true);
        expect(again).toEqual({ ...first, is_new: false });
        // The reference led to workspace A's attempt.
        expect(first.workspace_id).toBe(a.workspaceId);
        // The outbox is RLS-protected: count it as workspace A.
        await tx.query("select set_config('app.workspace_id', $1, true)", [a.workspaceId]);
        expect(await jobsFor(tx, first.id)).toBe(1);
      }),
    ).toBeNull();
  });

  it("matches nothing when a reference is not unique", async () => {
    expect(
      await attempt(app(null), async (tx) => {
        // The seed gives every workspace an attempt keyed att-1.
        expect((await record(tx, "evt-shared", "att-1")).workspace_id).toBeNull();
      }),
    ).toBeNull();
  });

  it("finds a card event's workspace by the issuer's card reference", async () => {
    expect(
      await attempt(app(null), async (tx) => {
        const r = await record(
          tx,
          "evt-card",
          null,
          "card_capture",
          "mock-issuer",
          "card",
          "card-2",
        );
        expect(r.workspace_id).toBe(b.workspaceId);
      }),
    ).toBeNull();
  });

  it("stores an unreadable body without a job, and an unmatched one until an hour has passed", async () => {
    await as(db, app(null), (tx) => record(tx, "evt-unreadable", null, null), true);
    await as(db, app(null), (tx) => record(tx, "evt-early", "not-yet-ours"), true);
    const state = async (key: string) =>
      (
        await db.query<{ state: string; workspace_id: string | null }>(
          "select state, workspace_id from webhook_events where event_key = $1",
          [key],
        )
      ).rows[0];
    expect(await state("evt-unreadable")).toEqual({ state: "unreadable", workspace_id: null });
    const match = (now: string) =>
      as(
        db,
        app(null),
        async (tx) =>
          (
            await tx.query<{ matched: number; unmatched: number }>(
              "select * from app.match_webhooks($1)",
              [now],
            )
          ).rows[0],
        true,
      );
    expect(await match(new Date().toISOString())).toEqual({ matched: 0, unmatched: 0 });
    expect(await state("evt-early")).toEqual({ state: "queued", workspace_id: null });
    expect(await match(new Date(Date.now() + 2 * 3_600_000).toISOString())).toEqual({
      matched: 0,
      unmatched: 1,
    });
    expect((await state("evt-early"))?.state).toBe("unmatched");
  });

  it("matches a webhook that beat our own commit", async () => {
    const reference = `late-${randomUUID()}`;
    await as(db, app(null), (tx) => record(tx, "evt-late", reference), true);
    await db.query(
      `insert into rail_attempts (workspace_id, intent_id, rail, provider_id, attempt_no,
         idempotency_key, status)
       values ($1, $2, 'transfer', 'mock-transfer', 2, $3, 'failed')`,
      [a.workspaceId, a.sendingIntentId, reference],
    );
    const r = await as(
      db,
      app(null),
      async (tx) =>
        (await tx.query<{ matched: number }>("select * from app.match_webhooks(now())")).rows[0],
      true,
    );
    expect(r?.matched).toBe(1);
  });

  it("keeps the body unchanged, a matched workspace fixed, and a final state final", async () => {
    const id = (await as(db, app(null), (tx) => record(tx, "evt-guard", ref), true)).id;
    expect(
      await attempt({ kind: "app", workspaceId: a.workspaceId }, (tx) =>
        tx.query("update webhook_events set state = 'applied' where id = $1", [id]),
      ),
    ).toBeNull();
    await db.query("update webhook_events set state = 'applied' where id = $1", [id]);
    expect(
      await attempt(app(), (tx) =>
        tx.query("update webhook_events set state = 'queued' where id = $1", [id]),
      ),
    ).toMatch(/a applied webhook is final/);
    expect(
      await attempt(app(), (tx) =>
        tx.query("update webhook_events set raw_body = '{}' where id = $1", [id]),
      ),
    ).toMatch(/permission denied/);
    // Even the owner cannot rewrite the body.
    await expect(
      db.query("update webhook_events set raw_body = '{}' where id = $1", [id]),
    ).rejects.toThrow(/only state and workspace may change/);
  });

  it("is invisible to another workspace", async () => {
    expect(
      await attempt(app(b), async (tx) => {
        const rows = await tx.query<{ n: number }>(
          "select count(*)::int as n from webhook_events where workspace_id = $1",
          [a.workspaceId],
        );
        expect(rows.rows[0]?.n).toBe(0);
      }),
    ).toBeNull();
  });
});

/** A balanced posting in workspace `ws` under `txn`. */
async function post(tx: Transaction, ws: SeededWorkspace, txn: string, kobo: number) {
  await tx.query(
    `insert into ledger_entries (workspace_id, txn_id, account_id, amount_minor, currency)
     values ($1, $2, $3, $5, 'NGN'), ($1, $2, $4, -$5::bigint, 'NGN')`,
    [ws.workspaceId, txn, ws.walletId, ws.holdId, kobo],
  );
}

async function settle(
  tx: Transaction,
  intentId: string,
  kind: string,
  extra: { issuer?: string; key?: string } = {},
) {
  const txn = randomUUID();
  await post(tx, a, txn, 100);
  await tx.query(
    `insert into settlement_events (workspace_id, intent_id, kind, issuer_id, provider_event_key,
       amount_minor, currency, txn_id)
     values ($1, $2, $3, $4, $5, 100, 'NGN', $6)`,
    [a.workspaceId, intentId, kind, extra.issuer ?? null, extra.key ?? null, txn],
  );
}

describe("settlement events", () => {
  it("allow each payout effect once per intent", async () => {
    expect(
      await attempt(app(), async (tx) => {
        await settle(tx, a.sendingIntentId, "payout_settled");
        await settle(tx, a.sendingIntentId, "payout_fee");
        await settle(tx, a.sendingIntentId, "payout_settled");
      }),
    ).toMatch(/settlement_events_once_per_intent_idx/);
  });

  it("allow each card event once, and one capture per card", async () => {
    const card = { issuer: "mock-issuer", key: "cap-1" };
    expect(
      await attempt(app(), async (tx) => {
        await settle(tx, a.cardIntentId, "card_capture", card);
        await settle(tx, a.cardIntentId, "card_refund", card);
      }),
    ).toMatch(/settlement_events_card_event_idx/);
    expect(
      await attempt(app(), async (tx) => {
        await settle(tx, a.cardIntentId, "card_capture", card);
        await settle(tx, a.cardIntentId, "card_capture", { ...card, key: "cap-2" });
      }),
    ).toMatch(/settlement_events_one_capture_idx/);
    expect(
      await attempt(app(), async (tx) => {
        await settle(tx, a.cardIntentId, "card_capture", card);
        await settle(tx, a.cardIntentId, "card_refund", { ...card, key: "ref-1" });
        await settle(tx, a.cardIntentId, "card_refund", { ...card, key: "ref-2" });
      }),
    ).toBeNull();
  });

  it("need the provider's event key for card events", async () => {
    expect(await attempt(app(), (tx) => settle(tx, a.cardIntentId, "card_capture"))).toMatch(
      /settlement_events_check/,
    );
  });

  it("commit only with their ledger transaction", async () => {
    expect(
      await attempt(app(), async (tx) => {
        await tx.query("set constraints all immediate");
        await tx.query(
          `insert into settlement_events (workspace_id, intent_id, kind, amount_minor, currency, txn_id)
           values ($1, $2, 'card_void', 100, 'NGN', $3)`,
          [a.workspaceId, a.cardIntentId, randomUUID()],
        );
      }),
    ).toMatch(/has no ledger transaction/);
  });

  it("are append-only", async () => {
    expect(
      await attempt(app(), (tx) => tx.query("update settlement_events set amount_minor = 1")),
    ).toMatch(/permission denied/);
    await expect(db.query("delete from settlement_events")).rejects.toThrow(/not allowed/);
  });
});

describe("intent moves and authorisations", () => {
  it("let a card payment or a settled one go to a person", async () => {
    expect(
      await attempt(app(), async (tx) => {
        for (const s of ["evaluating", "approved", "funding", "card_issued", "needs_attention"]) {
          await tx.query("update spend_intents set status = $1 where id = $2", [s, a.cardIntentId]);
        }
        await tx.query("update spend_intents set status = 'settled' where id = $1", [
          a.cardIntentId,
        ]);
        await tx.query("update spend_intents set status = 'needs_attention' where id = $1", [
          a.cardIntentId,
        ]);
      }),
    ).toBeNull();
  });

  it("record an issuer's request once, and a reason only for a decline", async () => {
    const insert = (tx: Transaction, requestId: string, outcome: string, reason: string | null) =>
      tx.query(
        `insert into card_authorisations (workspace_id, card_id, intent_id, amount_minor, currency,
           outcome, issuer_request_id, decline_reason)
         values ($1, $2, $3, 100, 'USD', $4, $5, $6)`,
        [a.workspaceId, a.cardId, a.cardIntentId, outcome, requestId, reason],
      );
    expect(
      await attempt(app(), async (tx) => {
        await insert(tx, "req-1", "decline", "over_limit");
        await insert(tx, "req-1", "approve", null);
      }),
    ).toMatch(/card_authorisations_request_idx/);
    expect(await attempt(app(), (tx) => insert(tx, "req-2", "approve", "over_limit"))).toMatch(
      /card_authorisations_reason_only_on_decline/,
    );
  });
});
