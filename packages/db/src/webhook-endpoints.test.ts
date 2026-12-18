/**
 * Migration 0036: webhooks to agents (ADR 0018, Q2 a).
 */
import { randomUUID } from "node:crypto";
import { PGlite } from "@electric-sql/pglite";
import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { as, freshDatabase } from "./test-support/pglite";
import { seedWorkspace, type SeededWorkspace } from "./test-support/seed";

let db: PGlite;
let a: SeededWorkspace;
let b: SeededWorkspace;

const SEALED = "v1.".padEnd(60, "x");
const NOW = "2030-01-01T00:00:00Z";

const inWs = <T>(ws: SeededWorkspace, sql: string, params: unknown[] = []) =>
  as(
    db,
    { kind: "app", workspaceId: ws.workspaceId },
    async (tx) => (await tx.query<T>(sql, params)).rows,
    true,
  );
const asWorker = <T>(sql: string, params: unknown[] = []) =>
  as(
    db,
    { kind: "app", workspaceId: null },
    async (tx) => (await tx.query<T>(sql, params)).rows,
    true,
  );

async function endpoint(ws: SeededWorkspace, events = ["intent.waiting", "intent.settled"]) {
  const rows = await inWs<{ id: string }>(
    ws,
    `insert into webhook_endpoints (workspace_id, url, events, secret_sealed, created_by_user)
     values ($1, 'https://agent.example.com/hooks', $2, $3, $4) returning id`,
    [ws.workspaceId, events, SEALED, ws.ownerId],
  );
  return rows[0]!.id;
}

async function intent(ws: SeededWorkspace) {
  const id = randomUUID();
  await db.query(
    `insert into spend_intents (id, workspace_id, agent_id, mandate_id, idempotency_key,
       request_hash, rail, amount_minor, currency, payee_id, task, reason)
     values ($1, $2, $3, $4, $5, $6, 'transfer', 500000, 'NGN', $7, 'Pay supplier', 'Invoice')`,
    [id, ws.workspaceId, ws.agentId, ws.ngnMandateId, randomUUID(), "f".repeat(64), ws.payeeId],
  );
  return id;
}

const move = async (id: string, ...statuses: string[]) => {
  for (const s of statuses)
    await db.query("update spend_intents set status = $1 where id = $2", [s, id]);
};

const deliveries = async (endpointId: string) =>
  (
    await db.query<{ event: string; state: string; attempts: number; intent_status: string }>(
      "select event, state, attempts, intent_status from webhook_deliveries where endpoint_id = $1 order by created_at",
      [endpointId],
    )
  ).rows;

beforeAll(async () => {
  db = await freshDatabase();
  a = await seedWorkspace(db, "Webhooks A");
  b = await seedWorkspace(db, "Webhooks B");
});

beforeEach(async () => {
  await db.exec(`
    alter table webhook_deliveries disable trigger webhook_deliveries_delete_rule;
    alter table webhook_endpoints disable trigger webhook_endpoints_guard;
    delete from webhook_deliveries; delete from webhook_endpoints;
    alter table webhook_deliveries enable trigger webhook_deliveries_delete_rule;
    alter table webhook_endpoints enable trigger webhook_endpoints_guard;`);
});

describe("webhook addresses", () => {
  it("a workspace sees its own addresses, never another's, and never the sealed secret", async () => {
    const id = await endpoint(a);
    expect(await inWs(a, "select id from webhook_endpoints")).toEqual([{ id }]);
    expect(await inWs(b, "select id from webhook_endpoints")).toEqual([]);
    await expect(inWs(a, "select secret_sealed from webhook_endpoints")).rejects.toThrow(
      /permission denied/,
    );
  });

  it("refuses an address that is not https, an unknown event, and both or neither author", async () => {
    const bad = (url: string, events: string[], user: string | null, key: string | null) =>
      inWs(
        a,
        `insert into webhook_endpoints (workspace_id, url, events, secret_sealed, created_by_user, created_by_key)
         values ($1, $2, $3, $4, $5, $6)`,
        [a.workspaceId, url, events, SEALED, user, key],
      );
    await expect(
      bad("http://agent.example.com", ["intent.settled"], a.ownerId, null),
    ).rejects.toThrow();
    await expect(
      bad("https://agent.example.com", ["intent.paid"], a.ownerId, null),
    ).rejects.toThrow();
    await expect(
      bad("https://agent.example.com", ["intent.settled"], null, null),
    ).rejects.toThrow();
  });

  it("holds a workspace to ten working addresses", async () => {
    for (let i = 0; i < 10; i += 1) await endpoint(a);
    await expect(endpoint(a)).rejects.toThrow(/at most 10/);
    const [first] = await inWs<{ id: string }>(a, "select id from webhook_endpoints limit 1");
    await inWs(
      a,
      "update webhook_endpoints set disabled_at = now(), disabled_reason = 'by_person' where id = $1",
      [first!.id],
    );
    await expect(endpoint(a)).resolves.toBeTypeOf("string");
  });

  it("lets only the off switch change, and only once", async () => {
    const id = await endpoint(a);
    await expect(
      inWs(a, "update webhook_endpoints set url = 'https://elsewhere.example.com' where id = $1", [
        id,
      ]),
    ).rejects.toThrow(/permission denied|only/);
    await inWs(
      a,
      "update webhook_endpoints set disabled_at = now(), disabled_reason = 'by_key' where id = $1",
      [id],
    );
    await expect(
      inWs(
        a,
        "update webhook_endpoints set disabled_at = null, disabled_reason = null where id = $1",
        [id],
      ),
    ).rejects.toThrow(/already off/);
    await expect(inWs(a, "delete from webhook_endpoints where id = $1", [id])).rejects.toThrow();
  });
});

describe("queueing deliveries", () => {
  it("queues one delivery per subscribed address when a payment reaches an event", async () => {
    const waiting = await endpoint(a, ["intent.waiting"]);
    const settled = await endpoint(a, ["intent.settled"]);
    const other = await endpoint(b, ["intent.waiting"]);
    const id = await intent(a);
    await move(id, "evaluating", "awaiting_approval");
    expect(await deliveries(waiting)).toEqual([
      {
        event: "intent.waiting",
        state: "pending",
        attempts: 0,
        intent_status: "awaiting_approval",
      },
    ]);
    expect(await deliveries(settled)).toEqual([]);
    expect(await deliveries(other)).toEqual([]);
  });

  it("maps rejected and expired to declined, and sends nothing for steps in between", async () => {
    const ep = await endpoint(a, ["intent.declined", "intent.approved", "intent.blocked"]);
    const one = await intent(a);
    await move(one, "evaluating", "awaiting_approval", "rejected");
    const two = await intent(a);
    await move(two, "evaluating", "awaiting_approval", "expired");
    const three = await intent(a);
    await move(three, "evaluating", "blocked");
    expect((await deliveries(ep)).map((d) => d.event)).toEqual([
      "intent.declined",
      "intent.declined",
      "intent.blocked",
    ]);
  });

  it("sends nothing to an address that is off", async () => {
    const ep = await endpoint(a, ["intent.waiting"]);
    await inWs(
      a,
      "update webhook_endpoints set disabled_at = now(), disabled_reason = 'by_person' where id = $1",
      [ep],
    );
    const id = await intent(a);
    await move(id, "evaluating", "awaiting_approval");
    expect(await deliveries(ep)).toEqual([]);
  });

  it("does not let the app write deliveries itself", async () => {
    const ep = await endpoint(a, ["intent.waiting"]);
    await expect(
      inWs(
        a,
        `insert into webhook_deliveries (workspace_id, endpoint_id, event, intent_id, intent_status)
         values ($1, $2, 'intent.waiting', $3, 'awaiting_approval')`,
        [a.workspaceId, ep, a.transferIntentId],
      ),
    ).rejects.toThrow(/permission denied/);
  });
});

describe("the worker's side", () => {
  async function queued() {
    const ep = await endpoint(a, ["intent.waiting"]);
    const id = await intent(a);
    await move(id, "evaluating", "awaiting_approval");
    await db.query(
      "update webhook_deliveries set next_attempt_at = $1::timestamptz - interval '1 second'",
      [NOW],
    );
    return ep;
  }

  const claim = (now = NOW) =>
    asWorker<{ id: string; url: string; secret_sealed: string; event: string; attempts: number }>(
      "select * from app.claim_webhook_deliveries(10, 30000, $1)",
      [now],
    );

  it("claims a due delivery once, with its address and sealed secret, until the lease ends", async () => {
    await queued();
    expect((await asWorker<{ d: boolean }>("select app.webhooks_due($1) as d", [NOW]))[0]!.d).toBe(
      true,
    );
    const [first] = await claim();
    expect(first).toMatchObject({
      url: "https://agent.example.com/hooks",
      secret_sealed: SEALED,
      attempts: 1,
    });
    expect(await claim()).toEqual([]);
    expect((await asWorker<{ d: boolean }>("select app.webhooks_due($1) as d", [NOW]))[0]!.d).toBe(
      false,
    );
    const later = await claim("2030-01-01T00:01:00Z");
    expect(later.map((d) => d.attempts)).toEqual([2]);
  });

  it("never counts a turned-off address's deliveries as due", async () => {
    const ep = await queued();
    await inWs(
      a,
      "update webhook_endpoints set disabled_at = now(), disabled_reason = 'by_person' where id = $1",
      [ep],
    );
    expect((await asWorker<{ d: boolean }>("select app.webhooks_due($1) as d", [NOW]))[0]!.d).toBe(
      false,
    );
    expect(await claim()).toEqual([]);
  });

  it("marks a delivery delivered", async () => {
    const ep = await queued();
    const [d] = await claim();
    await asWorker("select app.webhook_delivered($1, 200, $2)", [d!.id, NOW]);
    expect((await deliveries(ep))[0]!.state).toBe("delivered");
    expect(await claim("2031-01-01T00:00:00Z")).toEqual([]);
  });

  it("tries again a minute after the first failure, and gives up after the eighth", async () => {
    const ep = await queued();
    const [d] = await claim();
    await asWorker("select app.webhook_failed($1, 500, 'server error', $2)", [d!.id, NOW]);
    const [row] = (
      await db.query<{ next: string }>(
        "select (next_attempt_at - $1::timestamptz)::text as next from webhook_deliveries where id = $2",
        [NOW, d!.id],
      )
    ).rows;
    expect(row!.next).toBe("00:01:00");
    await db.query("update webhook_deliveries set attempts = 8 where id = $1", [d!.id]);
    await asWorker("select app.webhook_failed($1, null, 'timed out', $2)", [d!.id, NOW]);
    expect((await deliveries(ep))[0]!.state).toBe("dead");
  });

  it("turns an address off after five deliveries in a row give up", async () => {
    const ep = await endpoint(a, ["intent.waiting"]);
    for (let i = 0; i < 5; i += 1) {
      const id = await intent(a);
      await move(id, "evaluating", "awaiting_approval");
    }
    const ids = (
      await db.query<{ id: string }>("select id from webhook_deliveries where endpoint_id = $1", [
        ep,
      ])
    ).rows;
    await db.query("update webhook_deliveries set attempts = 8 where endpoint_id = $1", [ep]);
    for (const [i, { id }] of ids.entries()) {
      await asWorker("select app.webhook_failed($1, 404, 'not found', $2)", [id, NOW]);
      const [state] = (
        await db.query<{ disabled_reason: string | null }>(
          "select disabled_reason from webhook_endpoints where id = $1",
          [ep],
        )
      ).rows;
      expect(state!.disabled_reason).toBe(i === 4 ? "failing" : null);
    }
  });

  it("does not open the worker functions to other roles", async () => {
    await expect(
      as(db, { kind: "anon" }, (tx) =>
        tx.query("select * from app.claim_webhook_deliveries(1, 1000, now())"),
      ),
    ).rejects.toThrow(/permission denied/);
  });
});
