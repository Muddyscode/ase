/**
 * Migration 0038: clearing old webhook deliveries.
 */
import { randomUUID } from "node:crypto";
import { PGlite } from "@electric-sql/pglite";
import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { as, freshDatabase } from "./test-support/pglite";
import { seedWorkspace, type SeededWorkspace } from "./test-support/seed";

let db: PGlite;
let ws: SeededWorkspace;
let live: string;
let off: string;

const SEALED = "v1.".padEnd(60, "x");
const OLD = "now() - interval '31 days'";

const asApp = <T>(sql: string, params: unknown[] = []) =>
  as(
    db,
    { kind: "app", workspaceId: ws.workspaceId },
    async (tx) => (await tx.query<T>(sql, params)).rows,
    true,
  );

async function newEndpoint() {
  const rows = await asApp<{ id: string }>(
    `insert into webhook_endpoints (workspace_id, url, events, secret_sealed, created_by_user)
     values ($1, 'https://agent.example.com/hooks', $2, $3, $4) returning id`,
    [ws.workspaceId, ["intent.settled"], SEALED, ws.ownerId],
  );
  return rows[0]!.id;
}

async function intent() {
  const id = randomUUID();
  await db.query(
    `insert into spend_intents (id, workspace_id, agent_id, mandate_id, idempotency_key,
       request_hash, rail, amount_minor, currency, payee_id, task, reason)
     values ($1, $2, $3, $4, $5, $6, 'transfer', 500000, 'NGN', $7, 'Pay supplier', 'Invoice')`,
    [id, ws.workspaceId, ws.agentId, ws.ngnMandateId, randomUUID(), "f".repeat(64), ws.payeeId],
  );
  return id;
}

/** A delivery written straight in, as the owner, with a chosen age and state. */
async function delivery(endpointId: string, state: string, created: string) {
  const id = randomUUID();
  await db.query(
    `insert into webhook_deliveries (id, workspace_id, endpoint_id, event, intent_id,
       intent_status, state, attempts, created_at, delivered_at)
     values ($1, $2, $3, 'intent.settled', $4, 'settled', $5, 1, ${created},
       case when $5 = 'delivered' then ${created} end)`,
    [id, ws.workspaceId, endpointId, await intent(), state],
  );
  return id;
}

const left = async () =>
  (await db.query<{ id: string }>("select id from webhook_deliveries")).rows.map((r) => r.id);

const prune = async () =>
  (
    await as(
      db,
      { kind: "app", workspaceId: null },
      async (tx) =>
        (await tx.query<{ n: number }>("select app.prune_webhook_deliveries() as n")).rows,
      true,
    )
  )[0]!.n;

beforeAll(async () => {
  db = await freshDatabase();
  ws = await seedWorkspace(db, "Prune deliveries");
});

beforeEach(async () => {
  await db.exec(`
    alter table webhook_deliveries disable trigger webhook_deliveries_delete_rule;
    alter table webhook_endpoints disable trigger webhook_endpoints_guard;
    delete from webhook_deliveries; delete from webhook_endpoints;
    alter table webhook_deliveries enable trigger webhook_deliveries_delete_rule;
    alter table webhook_endpoints enable trigger webhook_endpoints_guard;`);
  live = await newEndpoint();
  off = await newEndpoint();
  await asApp(
    "update webhook_endpoints set disabled_at = now(), disabled_reason = 'by_person' where id = $1",
    [off],
  );
});

describe("pruning webhook deliveries", () => {
  it("deletes delivered and given-up deliveries older than 30 days", async () => {
    const d = await delivery(live, "delivered", OLD);
    const g = await delivery(live, "dead", OLD);
    const keep = await delivery(live, "delivered", "now() - interval '29 days'");
    expect(await prune()).toBe(2);
    expect(await left()).toEqual([keep]);
    expect([d, g]).not.toContain(keep);
  });

  it("keeps an old pending delivery that may still be sent", async () => {
    const p = await delivery(live, "pending", OLD);
    expect(await prune()).toBe(0);
    expect(await left()).toEqual([p]);
  });

  it("deletes old pending deliveries for a turned-off address", async () => {
    await delivery(off, "pending", OLD);
    const recent = await delivery(off, "pending", "now() - interval '1 day'");
    expect(await prune()).toBe(1);
    expect(await left()).toEqual([recent]);
  });

  it("can't be pushed forward by a future time", async () => {
    const recent = await delivery(live, "delivered", "now() - interval '1 day'");
    await as(
      db,
      { kind: "app", workspaceId: null },
      (tx) => tx.query("select app.prune_webhook_deliveries(now() + interval '90 days')"),
      true,
    );
    expect(await left()).toEqual([recent]);
  });

  it("refuses a delete of a recent delivery, even by the owner", async () => {
    const recent = await delivery(live, "delivered", "now() - interval '1 day'");
    await expect(
      db.query("delete from webhook_deliveries where id = $1", [recent]),
    ).rejects.toThrow(/kept for 30 days/);
  });

  it("refuses a delete of a pending delivery on a working address, even by the owner", async () => {
    const p = await delivery(live, "pending", OLD);
    await expect(db.query("delete from webhook_deliveries where id = $1", [p])).rejects.toThrow(
      /may still be sent/,
    );
  });

  it("leaves the app no direct delete", async () => {
    const d = await delivery(live, "delivered", OLD);
    await expect(asApp("delete from webhook_deliveries where id = $1", [d])).rejects.toThrow(
      /permission denied/,
    );
  });

  it("still lets the worker update the allowed columns only", async () => {
    const p = await delivery(live, "pending", "now()");
    await expect(
      db.query("update webhook_deliveries set event = 'intent.failed' where id = $1", [p]),
    ).rejects.toThrow(/only state, attempts/);
  });

  it("prune_old_rows runs both prunes", async () => {
    await delivery(live, "dead", OLD);
    await as(
      db,
      { kind: "app", workspaceId: null },
      (tx) => tx.query("select app.prune_old_rows()"),
      true,
    );
    expect(await left()).toEqual([]);
  });
});
