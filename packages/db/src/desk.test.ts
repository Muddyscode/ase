/**
 * Migration 0028: the payments desk (ADR 0017, D1 (a)). Every workspace has
 * one built-in agent that holds the payments people prepare. It has no key,
 * never changes, and is the only agent whose mandates may pay every saved
 * payee.
 */
import { randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import { beforeAll, describe, expect, it } from "vitest";
import { freshDatabase } from "./test-support/pglite";
import { seedWorkspace, type SeededWorkspace } from "./test-support/seed";

let db: PGlite;
let ws: SeededWorkspace;
let deskId: string;
let ngnMandateId: string;

const hash = (n: number) => n.toString(16).padStart(64, "0");

async function intent(agentId: string, mandateId: string, preparedBy: string | null) {
  await db.query(
    `insert into spend_intents (id, workspace_id, agent_id, mandate_id, idempotency_key,
       request_hash, rail, amount_minor, currency, payee_id, task, reason, prepared_by)
     values ($1, $2, $3, $4, $5, $6, 'transfer', 100000, 'NGN', $7, 'Pay supplier', 'Invoice', $8)`,
    [
      randomUUID(),
      ws.workspaceId,
      agentId,
      mandateId,
      randomUUID(),
      hash(15),
      ws.payeeId,
      preparedBy,
    ],
  );
}

beforeAll(async () => {
  db = await freshDatabase();
  ws = await seedWorkspace(db, "Desk test");
  const rows = await db.query<{ agent_id: string; mandate_id: string }>(
    `select a.id as agent_id, m.id as mandate_id from agents a
     join mandates m on m.agent_id = a.id and m.currency = 'NGN'
     where a.workspace_id = $1 and a.is_desk`,
    [ws.workspaceId],
  );
  deskId = rows.rows[0]?.agent_id ?? "";
  ngnMandateId = rows.rows[0]?.mandate_id ?? "";
});

describe("the payments desk", () => {
  it("comes with every new workspace, with a naira and a dollar mandate", async () => {
    const agent = await db.query(
      "select name, status, api_key_hash, key_prefix from agents where id = $1",
      [deskId],
    );
    expect(agent.rows).toEqual([
      { name: "Payments desk", status: "active", api_key_hash: null, key_prefix: null },
    ]);
    const mandates = await db.query(
      `select version, currency, budget_minor, single_cap_minor, approval_threshold_minor,
         payee_rules from mandates where agent_id = $1 order by version`,
      [deskId],
    );
    expect(mandates.rows).toEqual([
      {
        version: 1,
        currency: "NGN",
        budget_minor: 10000000000,
        single_cap_minor: 5000000000,
        approval_threshold_minor: 60000000,
        payee_rules: {
          transfer: { payeeIds: [], tags: [], everySaved: true },
          bill: { payeeIds: [], tags: [], everySaved: true },
        },
      },
      {
        version: 2,
        currency: "USD",
        budget_minor: 500000,
        single_cap_minor: 100000,
        approval_threshold_minor: 10000,
        payee_rules: { card: { mode: "deny", merchants: [] } },
      },
    ]);
  });

  it("is one per workspace", async () => {
    await expect(
      db.query(
        "insert into agents (workspace_id, name, is_desk) values ($1, 'Second desk', true)",
        [ws.workspaceId],
      ),
    ).rejects.toThrow(/agents_one_desk/);
  });

  it("has no key, so no program can sign in as it", async () => {
    const keys = await db.query("select 1 from api_keys where agent_id = $1", [deskId]);
    expect(keys.rows).toEqual([]);
    await expect(
      db.query(
        `insert into api_keys (workspace_id, agent_id, key_prefix, key_hash, environment, scopes)
         values ($1, $2, 'ase_desk01', $3, 'live', '{payments:create}')`,
        [ws.workspaceId, deskId, hash(1)],
      ),
    ).rejects.toThrow(/the payments desk has no keys/);
  });

  it("never changes", async () => {
    for (const change of [
      "update agents set name = 'Renamed' where id = $1",
      "update agents set status = 'paused' where id = $1",
    ]) {
      await expect(db.query(change, [deskId])).rejects.toThrow(/the payments desk does not change/);
    }
    await expect(
      db.query("update agents set api_key_hash = $2, key_prefix = 'ase_desk02' where id = $1", [
        deskId,
        hash(2),
      ]),
    ).rejects.toThrow();
  });

  it("is the only agent with no key", async () => {
    await expect(
      db.query("insert into agents (workspace_id, name) values ($1, 'Keyless')", [ws.workspaceId]),
    ).rejects.toThrow(/agents_desk_has_no_key/);
  });
});

describe("paying every saved payee", () => {
  it("is refused on any other agent's mandate", async () => {
    await expect(
      db.query(
        `insert into mandates (workspace_id, agent_id, version, purpose, currency, period,
           budget_minor, single_cap_minor, approval_threshold_minor, payee_rules,
           max_requests_per_hour, active_from)
         values ($1, $2, 3, 'Everything', 'NGN', 'month', 1000, 1000, 1000,
           '{"transfer": {"payeeIds": [], "tags": [], "everySaved": true}}', 10, now())`,
        [ws.workspaceId, ws.agentId],
      ),
    ).rejects.toThrow(/only the payments desk may pay every saved payee/);
  });
});

describe("payments a person prepares", () => {
  it("go through the desk", async () => {
    await expect(intent(deskId, ngnMandateId, ws.ownerId)).resolves.toBeUndefined();
  });

  it("never go through another agent", async () => {
    await expect(intent(ws.agentId, ws.ngnMandateId, ws.ownerId)).rejects.toThrow(
      /goes through the payments desk/,
    );
  });

  it("are the only payments the desk makes", async () => {
    await expect(intent(deskId, ngnMandateId, null)).rejects.toThrow(
      /goes through the payments desk/,
    );
  });
});
