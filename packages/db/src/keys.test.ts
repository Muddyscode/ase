/**
 * Migration 0027: API keys with scopes and limits, and key requests that
 * only an operator approves (ADR 0016 rules 39 to 42; ADR 0017, D2 (a)).
 */
import { randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import { beforeAll, describe, expect, it } from "vitest";
import type { Transaction } from "@electric-sql/pglite";
import { as, freshDatabase } from "./test-support/pglite";
import { seedWorkspace, type SeededWorkspace } from "./test-support/seed";

let db: PGlite;
let live: SeededWorkspace;
let other: SeededWorkspace;
let developer: string;
let approver: string;
let operator: string;

const hash = (n: number) => n.toString(16).padStart(64, "0");
const app = { kind: "app" as const, workspaceId: null };
// The API's calls, kept: each runs as ase_app and commits.
const commit = <T>(fn: (tx: Transaction) => Promise<T>) => as(db, app, fn, true);

async function authenticate(prefix: string) {
  return (
    await commit((tx) =>
      tx.query<{ agent_id: string; api_key_hash: string; status: string }>(
        "select * from app.authenticate_agent($1)",
        [prefix],
      ),
    )
  ).rows;
}

async function agentPrefix(agentId: string) {
  return (
    (
      await db.query<{ key_prefix: string }>("select key_prefix from agents where id = $1", [
        agentId,
      ])
    ).rows[0]?.key_prefix ?? ""
  );
}

async function requestKey(
  source: string,
  workspaceId: string | null,
  userId: string | null,
  environment = "live",
  scopes = ["payments:create", "receipts:read"],
) {
  return (
    (
      await commit((tx) =>
        tx.query<{ id: string }>(
          `select app.request_key($1, $2, $3, 'dev@example.com', 'Ada', 'Ada Ltd',
           'Pay suppliers from our agent', $4, $5::text[]) as id`,
          [source, workspaceId, userId, environment, scopes],
        ),
      )
    ).rows[0]?.id ?? ""
  );
}

async function decide(requestId: string, approve: boolean, workspaceId: string | null = null) {
  await commit((tx) =>
    tx.query("select app.admin_decide_key_request($1, $2, $3, $4, null)", [
      operator,
      requestId,
      approve,
      workspaceId,
    ]),
  );
}

async function createKey(userId: string, requestId: string, agentId: string, prefix: string) {
  return (
    (
      await commit((tx) =>
        tx.query<{ id: string }>(
          "select app.create_key($1, $2, $3, $4, $5, $6::bigint, $7::bigint, $8) as id",
          [userId, requestId, agentId, hash(7), prefix, 100000, 500000, 60],
        ),
      )
    ).rows[0]?.id ?? ""
  );
}

beforeAll(async () => {
  db = await freshDatabase();
  live = await seedWorkspace(db, "Live Co");
  other = await seedWorkspace(db, "Other Co");
  developer = randomUUID();
  approver = live.approverId;
  operator = randomUUID();
  await db.query("insert into auth.users (id) values ($1), ($2)", [developer, operator]);
  await db.query("insert into members (workspace_id, user_id, role) values ($1, $2, 'developer')", [
    live.workspaceId,
    developer,
  ]);
  await db.query("insert into operators (user_id) values ($1)", [operator]);
});

describe("keys that already exist", () => {
  it("are copied with all three scopes and still sign agents in", async () => {
    const prefix = await agentPrefix(live.agentId);
    const keys = await db.query<{ scopes: string[]; environment: string }>(
      "select scopes, environment from api_keys where key_prefix = $1",
      [prefix],
    );
    expect(keys.rows).toEqual([
      { scopes: ["payments:create", "receipts:read", "webhooks:manage"], environment: "live" },
    ]);
    const found = await authenticate(prefix);
    expect(found).toHaveLength(1);
    expect(found[0]?.agent_id).toBe(live.agentId);
  });

  it("follow the agent's key when the owner replaces it, and the old one stops", async () => {
    const old = await agentPrefix(other.agentId);
    await commit((tx) =>
      tx.query("select app.replace_agent_key($1, $2, $3, $4)", [
        other.ownerId,
        other.agentId,
        hash(3),
        "newkey_other",
      ]),
    );
    expect(await authenticate(old)).toHaveLength(0);
    const found = await authenticate("newkey_other");
    expect(found[0]?.api_key_hash).toBe(hash(3));
  });
});

describe("asking for a key", () => {
  it("from the public page names no workspace and no person", async () => {
    await expect(requestKey("public_page", live.workspaceId, null)).rejects.toThrow(
      /names no workspace/,
    );
    expect(await requestKey("public_page", null, null, "sandbox")).toMatch(/[0-9a-f-]{36}/);
  });

  it("from the public page keeps the framework, the band and the callback (0044)", async () => {
    const ask = (band: string, callback: string | null) =>
      commit(async (tx) => {
        const r = await tx.query<{ id: string }>(
          `select app.request_key_public('bisi@example.com', 'Bisi', null, 'Pay riders',
             'LangGraph', $1, $2, array['payments:create']) as id`,
          [band, callback],
        );
        return r.rows[0]?.id ?? "";
      });
    await expect(ask("lots", null)).rejects.toThrow(/monthly_payments/);
    await expect(ask("under_100", "http://bisi.example.com")).rejects.toThrow(/callback_url/);
    const id = await ask("over_10000", "https://bisi.example.com/ase");
    const row = await db.query<Record<string, string>>(
      `select source, environment, framework, monthly_payments, callback_url
         from key_requests where id = $1`,
      [id],
    );
    expect(row.rows[0]).toEqual({
      source: "public_page",
      environment: "sandbox",
      framework: "LangGraph",
      monthly_payments: "over_10000",
      callback_url: "https://bisi.example.com/ase",
    });
    // Only the public page may carry these answers.
    const inApp = await requestKey("app", live.workspaceId, developer);
    await expect(
      db.query("update key_requests set framework = 'x' where id = $1", [inApp]),
    ).rejects.toThrow(/key_requests_public_details/);
  });

  it("in the app is for owners and developers only", async () => {
    await expect(requestKey("app", live.workspaceId, approver)).rejects.toThrow(
      /only an owner or developer/,
    );
    expect(await requestKey("app", live.workspaceId, developer)).toMatch(/[0-9a-f-]{36}/);
  });

  it("cannot ask for a scope that adds payees", async () => {
    await expect(
      requestKey("app", live.workspaceId, developer, "live", ["payees:create"]),
    ).rejects.toThrow(/check constraint/);
  });
});

describe("deciding a request", () => {
  it("is for operators only, once, and is logged", async () => {
    const id = await requestKey("app", live.workspaceId, developer);
    await expect(
      commit((tx) =>
        tx.query("select app.admin_decide_key_request($1, $2, true, null, null)", [
          live.ownerId,
          id,
        ]),
      ),
    ).rejects.toThrow(/not an operator/);
    await decide(id, false);
    await expect(decide(id, true)).rejects.toThrow(/already decided/);
    const logged = await db.query<{ action: string }>(
      "select action from admin_actions where target_id = $1",
      [id],
    );
    expect(logged.rows.map((r) => r.action)).toEqual(["reject_key_request"]);
  });

  it("from the public page needs a workspace of the right kind", async () => {
    const id = await requestKey("public_page", null, null, "sandbox");
    await expect(decide(id, true)).rejects.toThrow(/name the workspace/);
    await expect(decide(id, true, live.workspaceId)).rejects.toThrow(/not a sandbox workspace/);
    const liveId = await requestKey("public_page", null, null, "live");
    await decide(liveId, true, live.workspaceId);
    const row = await db.query<{ status: string; workspace_id: string }>(
      "select status, workspace_id from key_requests where id = $1",
      [liveId],
    );
    expect(row.rows[0]).toEqual({ status: "approved", workspace_id: live.workspaceId });
  });
});

describe("making, rotating and revoking keys", () => {
  it("needs an approved request, makes one key with its scopes, and only once", async () => {
    const pending = await requestKey("app", live.workspaceId, developer);
    await expect(createKey(developer, pending, live.agentId, "devkey_a")).rejects.toThrow(
      /needs an approved request/,
    );
    await decide(pending, true);
    await expect(createKey(approver, pending, live.agentId, "devkey_a")).rejects.toThrow(
      /only an owner or developer/,
    );
    await expect(createKey(developer, pending, other.agentId, "devkey_a")).rejects.toThrow(
      /no such agent/,
    );
    const keyId = await createKey(developer, pending, live.agentId, "devkey_a");
    await expect(createKey(developer, pending, live.agentId, "devkey_b")).rejects.toThrow(
      /already made its key/,
    );
    const key = await commit((tx) =>
      tx.query<{ key_id: string; scopes: string[]; limit_per_payment_minor: string }>(
        "select key_id, scopes, limit_per_payment_minor::text from app.authenticate_key('devkey_a')",
      ),
    );
    expect(key.rows[0]).toEqual({
      key_id: keyId,
      scopes: ["payments:create", "receipts:read"],
      limit_per_payment_minor: "100000",
    });
    expect(await authenticate("devkey_a")).toHaveLength(1);
  });

  it("rotates to a new key and keeps the old one until it is revoked", async () => {
    const req = await requestKey("app", live.workspaceId, developer);
    await decide(req, true);
    const first = await createKey(developer, req, live.agentId, "rotate_1");
    const second = (
      await commit((tx) =>
        tx.query<{ id: string }>("select app.rotate_key($1, $2, $3, 'rotate_2') as id", [
          developer,
          first,
          hash(9),
        ]),
      )
    ).rows[0]?.id;
    const rows = await db.query<{ rotated_from: string; scopes: string[] }>(
      "select rotated_from, scopes from api_keys where id = $1",
      [second],
    );
    expect(rows.rows[0]?.rotated_from).toBe(first);
    expect(await authenticate("rotate_1")).toHaveLength(1);
    await expect(
      commit((tx) => tx.query("select app.revoke_key($1, $2)", [developer, first])),
    ).rejects.toThrow(/only an owner/);
    await commit((tx) => tx.query("select app.revoke_key($1, $2)", [live.ownerId, first]));
    expect(await authenticate("rotate_1")).toHaveLength(0);
    expect(await authenticate("rotate_2")).toHaveLength(1);
  });

  it("refuses a prefix that is taken anywhere", async () => {
    const req = await requestKey("app", live.workspaceId, developer);
    await decide(req, true);
    await expect(
      createKey(developer, req, live.agentId, await agentPrefix(live.agentId)),
    ).rejects.toThrow(/prefix is taken/);
  });

  it("lets the console revoke any key with a reason, and logs it", async () => {
    const req = await requestKey("app", live.workspaceId, developer);
    await decide(req, true);
    const keyId = await createKey(developer, req, live.agentId, "console_1");
    await expect(
      commit((tx) => tx.query("select app.admin_revoke_key($1, $2, ' ')", [operator, keyId])),
    ).rejects.toThrow(/a reason is required/);
    await commit((tx) =>
      tx.query("select app.admin_revoke_key($1, $2, 'leaked in a public repo')", [operator, keyId]),
    );
    expect(await authenticate("console_1")).toHaveLength(0);
    const logged = await db.query<{ action: string }>(
      "select action from admin_actions where target_id = $1",
      [keyId],
    );
    expect(logged.rows.map((r) => r.action)).toEqual(["revoke_key"]);
  });
});

describe("a key row", () => {
  it("changes only by being revoked, once, and is never deleted", async () => {
    const prefix = await agentPrefix(live.agentId);
    await expect(
      db.query("update api_keys set scopes = '{receipts:read}' where key_prefix = $1", [prefix]),
    ).rejects.toThrow(/only revoked_at may change/);
    await expect(db.query("delete from api_keys where key_prefix = $1", [prefix])).rejects.toThrow(
      /DELETE on api_keys is not allowed/,
    );
  });

  it("is seen by owners and developers without its hash, and by no one else", async () => {
    const seen = await as(
      db,
      { kind: "member", userId: developer },
      async (tx) =>
        (await tx.query<{ n: number }>("select count(*)::int as n from api_keys")).rows[0]?.n,
    );
    expect(seen).toBeGreaterThan(0);
    const byApprover = await as(
      db,
      { kind: "member", userId: approver },
      async (tx) =>
        (await tx.query<{ n: number }>("select count(*)::int as n from api_keys")).rows[0]?.n,
    );
    expect(byApprover).toBe(0);
    await expect(
      as(db, { kind: "member", userId: developer }, (tx) =>
        tx.query("select key_hash from api_keys"),
      ),
    ).rejects.toThrow(/permission denied/);
  });

  it("is not seen by another workspace's app session", async () => {
    const seen = await as(
      db,
      { kind: "app", workspaceId: other.workspaceId },
      async (tx) =>
        (
          await tx.query<{ n: number }>(
            "select count(*)::int as n from api_keys where workspace_id = $1",
            [live.workspaceId],
          )
        ).rows[0]?.n,
    );
    expect(seen).toBe(0);
  });
});
