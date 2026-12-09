/**
 * Migration 0017 (ADR 0011, 2.4 and 2.5): the database refuses a broken
 * link, and every change a receipt records queues a seal job.
 */
import type { PGlite, Transaction } from "@electric-sql/pglite";
import { beforeAll, describe, expect, it } from "vitest";
import { as, freshDatabase, type Actor } from "./test-support/pglite";
import {
  FAKE_KEY_ID,
  FAKE_SIGNATURE,
  receiptHash,
  seedWorkspace,
  type SeededWorkspace,
} from "./test-support/seed";

let db: PGlite;
let a: SeededWorkspace;
let b: SeededWorkspace;

beforeAll(async () => {
  db = await freshDatabase();
  a = await seedWorkspace(db, "Workspace A");
  b = await seedWorkspace(db, "Workspace B");
});

const app = (ws: SeededWorkspace): Actor => ({ kind: "app", workspaceId: ws.workspaceId });

/** Run as the app and roll back; the error message, or null. */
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

interface Row {
  seq: number;
  kind?: "receipt" | "addendum";
  intentId?: string;
  receiptSeq?: number | null;
  canonical?: string;
  prevHash?: string | null;
  hash?: string;
}

/** The seed's receipt is seq 1 for the card intent, canonical '{}'. */
const seedHead = (ws: SeededWorkspace) => receiptHash(ws.workspaceId, 1, null, "{}");

function insert(tx: Transaction, ws: SeededWorkspace, r: Row) {
  const canonical = r.canonical ?? `{"n":"${r.seq}"}`;
  const prevHash = r.prevHash === undefined ? seedHead(ws) : r.prevHash;
  return tx.query(
    `insert into receipts (workspace_id, intent_id, seq, kind, receipt_seq, canonical, hash,
       prev_hash, signature, key_id)
     values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`,
    [
      ws.workspaceId,
      r.intentId ?? ws.transferIntentId,
      r.seq,
      r.kind ?? "receipt",
      r.receiptSeq ?? null,
      canonical,
      r.hash ?? receiptHash(ws.workspaceId, r.seq, prevHash, canonical),
      prevHash,
      FAKE_SIGNATURE,
      FAKE_KEY_ID,
    ],
  );
}

describe("the link trigger", () => {
  it("accepts the next entry, correctly linked", async () => {
    expect(await attempt(app(a), (tx) => insert(tx, a, { seq: 2 }))).toBeNull();
  });

  it("generates body from the exact stored text", async () => {
    await as(db, app(a), async (tx) => {
      await insert(tx, a, { seq: 2, canonical: '{"a":"1","b":[true,null]}' });
      const row = await tx.query<{ body: unknown; canonical: string }>(
        "select body, canonical from receipts where seq = 2 and workspace_id = $1",
        [a.workspaceId],
      );
      expect(row.rows[0]).toEqual({
        body: { a: "1", b: [true, null] },
        canonical: '{"a":"1","b":[true,null]}',
      });
      throw new Error("rollback");
    }).catch((e: Error) => {
      if (e.message !== "rollback") throw e;
    });
  });

  it.each<[string, Row, RegExp]>([
    ["a hash that does not match", { seq: 2, hash: "f".repeat(64) }, /hash does not match/],
    ["a skipped seq", { seq: 3 }, /does not follow/],
    ["a seq used again", { seq: 1, prevHash: null }, /does not follow|duplicate/],
    ["a wrong prev_hash", { seq: 2, prevHash: "e".repeat(64) }, /prev_hash/],
    ["no prev_hash after the first", { seq: 2, prevHash: null }, /prev_hash|check/],
    [
      "a second receipt for the same intent",
      { seq: 2, intentId: "" },
      /receipts_one_per_intent_idx|duplicate/,
    ],
    [
      "an addendum naming no receipt",
      { seq: 2, kind: "addendum", receiptSeq: null },
      /must name its intent's receipt|receipts_addendum_names_receipt/,
    ],
    [
      "an addendum naming another intent's receipt",
      { seq: 2, kind: "addendum", receiptSeq: 1 },
      /must name its intent's receipt/,
    ],
  ])("refuses %s", async (_name, row, message) => {
    const r: Row = row.intentId === "" ? { ...row, intentId: a.cardIntentId } : row;
    expect(await attempt(app(a), (tx) => insert(tx, a, r))).toMatch(message);
  });

  it("accepts an addendum that names its intent's receipt", async () => {
    expect(
      await attempt(app(a), (tx) =>
        insert(tx, a, { seq: 2, kind: "addendum", receiptSeq: 1, intentId: a.cardIntentId }),
      ),
    ).toBeNull();
  });

  it("keeps each workspace's chain separate", async () => {
    // B's chain has its own seq 1; A's head does not link into it.
    expect(await attempt(app(b), (tx) => insert(tx, b, { seq: 2, prevHash: seedHead(a) }))).toMatch(
      /prev_hash/,
    );
    expect(await attempt(app(b), (tx) => insert(tx, b, { seq: 2 }))).toBeNull();
  });

  it("refuses an insert into another workspace's chain", async () => {
    // A cannot see B's chain, so to A it looks empty; a "first" entry still fails RLS.
    expect(await attempt(app(a), (tx) => insert(tx, b, { seq: 1, prevHash: null }))).toMatch(
      /row-level security/,
    );
  });

  it("never lets an entry change or go", async () => {
    expect(
      await attempt(app(a), (tx) =>
        tx.query("update receipts set canonical = '{}' where workspace_id = $1", [a.workspaceId]),
      ),
    ).not.toBeNull();
    expect(
      await attempt({ kind: "app", workspaceId: a.workspaceId }, (tx) =>
        tx.query("delete from receipts where workspace_id = $1", [a.workspaceId]),
      ),
    ).not.toBeNull();
  });
});

describe("seal jobs", () => {
  const sealJobs = (tx: Transaction, intentId: string) =>
    tx
      .query<{ n: number }>(
        `select count(*)::int as n from outbox
         where kind = 'seal_receipt' and payload ->> 'intent_id' = $1`,
        [intentId],
      )
      .then((r) => r.rows[0]?.n ?? 0);

  it("queues one when an intent reaches an outcome or needs a person", async () => {
    await as(db, app(a), async (tx) => {
      const before = await sealJobs(tx, a.sendingIntentId);
      await tx.query("update spend_intents set status = 'confirming' where id = $1", [
        a.sendingIntentId,
      ]);
      expect(await sealJobs(tx, a.sendingIntentId)).toBe(before);
      await tx.query("update spend_intents set status = 'needs_attention' where id = $1", [
        a.sendingIntentId,
      ]);
      expect(await sealJobs(tx, a.sendingIntentId)).toBe(before + 1);
      await tx.query("update spend_intents set status = 'failed' where id = $1", [
        a.sendingIntentId,
      ]);
      expect(await sealJobs(tx, a.sendingIntentId)).toBe(before + 2);
      throw new Error("rollback");
    }).catch((e: Error) => {
      if (e.message !== "rollback") throw e;
    });
  });

  it("queues one for every effect on money and every card or attempt change", async () => {
    await as(db, app(a), async (tx) => {
      const card = await sealJobs(tx, a.cardIntentId);
      await tx.query("update cards set status = 'closed' where id = $1", [a.cardId]);
      expect(await sealJobs(tx, a.cardIntentId)).toBe(card + 1);
      const sending = await sealJobs(tx, a.sendingIntentId);
      await tx.query("update rail_attempts set status = 'failed' where id = $1", [a.attemptId]);
      expect(await sealJobs(tx, a.sendingIntentId)).toBe(sending + 1);
      throw new Error("rollback");
    }).catch((e: Error) => {
      if (e.message !== "rollback") throw e;
    });
    // The seed's settlement row queued one for the transfer intent.
    await as(db, app(a), async (tx) => {
      expect(await sealJobs(tx, a.transferIntentId)).toBe(1);
    });
  });
});

describe("app.receipt_workspaces", () => {
  it("lists every workspace with intents, for the verify command", async () => {
    const rows = await as(db, { kind: "app", workspaceId: null }, (tx) =>
      tx.query<{ id: string }>("select id from app.receipt_workspaces() as id"),
    );
    expect(rows.rows.map((r) => r.id).sort()).toEqual([a.workspaceId, b.workspaceId].sort());
  });

  it("is not open to members or anyone else", async () => {
    expect(
      await attempt({ kind: "member", userId: a.ownerId }, (tx) =>
        tx.query("select app.receipt_workspaces()"),
      ),
    ).toMatch(/permission denied/);
  });
});
