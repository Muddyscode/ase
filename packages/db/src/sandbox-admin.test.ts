/**
 * Migration 0019: access requests, the admin console's functions, the
 * sandbox gate and the Claude spend limit (ADR 0014, 2.2; ADR 0015).
 */
import { randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import { beforeAll, describe, expect, it } from "vitest";
import { as, freshDatabase } from "./test-support/pglite";
import { seedWorkspace, type SeededWorkspace } from "./test-support/seed";

let db: PGlite;
let live: SeededWorkspace;
const operator = randomUUID();
const asker = randomUUID();
const other = randomUUID();
const app = { kind: "app", workspaceId: null } as const;
const DAY = "2000-01-01T00:00:00Z";
const hash = (c: string) => c.repeat(64);

async function user(id: string): Promise<void> {
  await db.query("insert into auth.users (id) values ($1)", [id]);
}

async function call<T>(sql: string, params: unknown[] = []): Promise<T[]> {
  return as(db, app, async (tx) => (await tx.query<T>(sql, params)).rows, true);
}

async function ask(userId: string, name = "Ada"): Promise<string> {
  const rows = await call<{ id: string }>(
    "select * from app.insert_access_request($1, $2, $3, $4, $5)",
    [userId, `${name.toLowerCase()}@example.com`, name, "A bookkeeping agent", ""],
  );
  const id = rows[0]?.id;
  if (id === undefined) throw new Error("no request");
  return id;
}

beforeAll(async () => {
  db = await freshDatabase();
  live = await seedWorkspace(db, "Live");
  await user(operator);
  await user(asker);
  await user(other);
  await db.query("insert into operators (user_id) values ($1)", [operator]);
});

describe("tables", () => {
  it.each([
    "operators",
    "people",
    "access_requests",
    "admin_actions",
    "platform_settings",
    "claude_calls",
  ])("%s cannot be read directly by ase_app", async (table) => {
    await expect(call(`select * from public.${table}`)).rejects.toThrow(/permission denied/);
  });

  it("starts with a $10 Claude limit and checks on", async () => {
    const rows = await db.query("select * from platform_settings");
    expect(rows.rows).toMatchObject([
      { claude_monthly_limit_micro_usd: 10_000_000, claude_checks_enabled: true },
    ]);
  });

  it("keeps existing workspaces live", async () => {
    const rows = await db.query<{ kind: string }>("select kind from workspaces where id = $1", [
      live.workspaceId,
    ]);
    expect(rows.rows[0]?.kind).toBe("live");
  });

  it("refuses a sandbox without a status and limit", async () => {
    await expect(
      db.query("insert into workspaces (name, kind) values ('X', 'sandbox')"),
    ).rejects.toThrow(/workspaces_sandbox_fields/);
  });
});

describe("people and requests", () => {
  it("records a sign-in and updates it", async () => {
    await call("select app.see_person($1, $2)", [asker, "ada@example.com"]);
    await call("select app.see_person($1, $2)", [asker, ""]);
    const rows = await db.query<{ email: string }>("select email from people where user_id = $1", [
      asker,
    ]);
    expect(rows.rows).toEqual([{ email: "ada@example.com" }]);
  });

  it("allows one open request per person", async () => {
    await ask(other, "Bo");
    await expect(ask(other, "Bo")).rejects.toThrow(/access_requests_one_open_idx/);
  });

  it("shows a person their latest request", async () => {
    const rows = await call<{ status: string }>("select * from app.latest_access_request($1)", [
      other,
    ]);
    expect(rows).toMatchObject([{ status: "pending" }]);
  });
});

describe("admin functions", () => {
  it("refuse anyone who is not an operator", async () => {
    await expect(
      call("select * from app.admin_overview($1, $2, $2)", [asker, DAY]),
    ).rejects.toThrow(/not an operator/);
    await expect(
      call("select * from app.admin_update_settings($1, 1, null)", [live.ownerId]),
    ).rejects.toThrow(/not an operator/);
  });

  it("cannot be called by a signed-in person directly", async () => {
    await expect(
      as(db, { kind: "member", userId: operator }, (tx) =>
        tx.query("select * from app.admin_overview($1, $2, $2)", [operator, DAY]),
      ),
    ).rejects.toThrow(/permission denied/);
  });

  it("approves a request into a working sandbox, once", async () => {
    const id = await ask(asker);
    const first = await call<{ workspace_id: string; agent_id: string; created: boolean }>(
      "select * from app.admin_approve_request($1, $2, $3, $4)",
      [operator, id, hash("a"), "ase_sandbox0001"],
    );
    expect(first[0]?.created).toBe(true);
    const again = await call<{ workspace_id: string; created: boolean }>(
      "select * from app.admin_approve_request($1, $2, $3, $4)",
      [operator, id, hash("b"), "ase_sandbox0002"],
    );
    expect(again).toEqual([
      { workspace_id: first[0]?.workspace_id, agent_id: first[0]?.agent_id, created: false },
    ]);

    const ws = first[0]?.workspace_id;
    const w = await db.query(
      "select kind, sandbox_status, daily_intent_limit from workspaces where id = $1",
      [ws],
    );
    expect(w.rows).toEqual([{ kind: "sandbox", sandbox_status: "active", daily_intent_limit: 50 }]);
    const m = await db.query("select user_id, role from members where workspace_id = $1", [ws]);
    expect(m.rows).toEqual([{ user_id: asker, role: "owner" }]);
    const mandate = await db.query(
      `select m.currency, m.budget_minor, m.approval_threshold_minor, m.payee_rules from mandates m
       join agents a on a.id = m.agent_id and not a.is_desk where m.workspace_id = $1`,
      [ws],
    );
    expect(mandate.rows).toEqual([
      {
        currency: "USD",
        budget_minor: 50000,
        approval_threshold_minor: 10000,
        payee_rules: { card: { mode: "deny", merchants: [] } },
      },
    ]);
    const wallet = await db.query<{ sum: number }>(
      `select sum(e.amount_minor) as sum from ledger_entries e
       join ledger_accounts a on a.id = e.account_id
       where e.workspace_id = $1 and a.kind = 'wallet'`,
      [ws],
    );
    expect(Number(wallet.rows[0]?.sum)).toBe(200000000);
    const log = await db.query("select action from admin_actions where target_id = $1", [id]);
    expect(log.rows).toEqual([{ action: "approve_request" }]);
  });

  it("rejects only a waiting request, and keeps the note", async () => {
    const id = (
      await db.query<{ id: string }>(
        "select id from access_requests where user_id = $1 and status = 'pending'",
        [other],
      )
    ).rows[0]?.id;
    expect(
      await call("select app.admin_reject_request($1, $2, 'Not yet') as ok", [operator, id]),
    ).toEqual([{ ok: true }]);
    expect(
      await call("select app.admin_reject_request($1, $2, 'Again') as ok", [operator, id]),
    ).toEqual([{ ok: false }]);
    await expect(
      call("select * from app.admin_approve_request($1, $2, $3, $4)", [
        operator,
        id,
        hash("c"),
        "ase_sandbox0003",
      ]),
    ).rejects.toThrow(/request is rejected/);
  });

  it("counts people and requests in the overview", async () => {
    const rows = await call<Record<string, unknown>>(
      "select * from app.admin_overview($1, $2, $2)",
      [operator, DAY],
    );
    expect(rows[0]).toMatchObject({
      signed_in: 1,
      requests: 2,
      pending: 0,
      approved: 1,
      rejected: 1,
      sandboxes: 1,
      limit_micro_usd: 10_000_000,
      checks_enabled: true,
    });
  });
});

describe("sandbox controls", () => {
  let ws: string;
  let agentId: string;

  beforeAll(async () => {
    const rows = await db.query<{ workspace_id: string }>(
      "select workspace_id from access_requests where user_id = $1 and status = 'approved'",
      [asker],
    );
    ws = rows.rows[0]?.workspace_id ?? "";
    agentId =
      (
        await db.query<{ id: string }>(
          "select id from agents where workspace_id = $1 and not is_desk",
          [ws],
        )
      ).rows[0]?.id ?? "";
  });

  it("does not let ase_app change a key directly", async () => {
    await expect(
      as(db, { kind: "app", workspaceId: ws }, (tx) =>
        tx.query("update agents set api_key_hash = $1 where id = $2", [hash("f"), agentId]),
      ),
    ).rejects.toThrow(/permission denied/);
  });

  it("pauses, changes the limit and resumes, logging each", async () => {
    await call("select app.admin_update_sandbox($1, $2, 'pause', null)", [operator, ws]);
    expect(await call("select sandbox_status from app.sandbox_gate($1, $2)", [ws, DAY])).toEqual([
      { sandbox_status: "paused" },
    ]);
    await call("select app.admin_update_sandbox($1, $2, 'limit', 120)", [operator, ws]);
    await call("select app.admin_update_sandbox($1, $2, 'resume', null)", [operator, ws]);
    const gate = await call("select * from app.sandbox_gate($1, $2)", [ws, DAY]);
    expect(gate).toEqual([
      { kind: "sandbox", sandbox_status: "active", daily_intent_limit: 120, intents_today: 0 },
    ]);
  });

  it("refuses a daily limit outside 1 to 500", async () => {
    await expect(
      call("select app.admin_update_sandbox($1, $2, 'limit', 501)", [operator, ws]),
    ).rejects.toThrow(/daily_intent_limit/);
  });

  it("will not touch a live workspace", async () => {
    expect(
      await call("select app.admin_update_sandbox($1, $2, 'pause', null) as ok", [
        operator,
        live.workspaceId,
      ]),
    ).toEqual([{ ok: false }]);
  });

  it("lets only the owner replace the agent's key", async () => {
    expect(
      await call("select * from app.replace_agent_key($1, $2, $3, $4)", [
        other,
        agentId,
        hash("d"),
        "ase_sandbox0004",
      ]),
    ).toEqual([]);
    const rows = await call<{ agent_id: string }>(
      "select * from app.replace_agent_key($1, $2, $3, $4)",
      [asker, agentId, hash("e"), "ase_sandbox0005"],
    );
    expect(rows[0]?.agent_id).toBe(agentId);
    const a = await db.query("select api_key_hash, key_prefix from agents where id = $1", [
      agentId,
    ]);
    expect(a.rows).toEqual([{ api_key_hash: hash("e"), key_prefix: "ase_sandbox0005" }]);
  });

  it("holds sandbox Claude checks once the month's spend reaches the limit, never live ones", async () => {
    expect(await call("select app.claude_allowed($1, $2) as ok", [ws, DAY])).toEqual([
      { ok: true },
    ]);
    await call("select app.record_claude_call($1, 'claude-haiku-5-5', 400, 60, 70, true)", [ws]);
    await call("select * from app.admin_update_settings($1, 70, null)", [operator]);
    expect(await call("select app.claude_allowed($1, $2) as ok", [ws, DAY])).toEqual([
      { ok: false },
    ]);
    expect(await call("select app.claude_allowed($1, $2) as ok", [live.workspaceId, DAY])).toEqual([
      { ok: true },
    ]);
    await call("select * from app.admin_update_settings($1, 10000000, false)", [operator]);
    expect(await call("select app.claude_allowed($1, $2) as ok", [ws, DAY])).toEqual([
      { ok: false },
    ]);
    await call("select * from app.admin_update_settings($1, null, true)", [operator]);
    expect(await call("select app.claude_allowed($1, $2) as ok", [ws, DAY])).toEqual([
      { ok: true },
    ]);
  });

  it("lists the sandbox with its spend", async () => {
    const rows = await call<Record<string, unknown>>(
      "select * from app.admin_sandboxes($1, $2, $2)",
      [operator, DAY],
    );
    expect(rows).toMatchObject([
      {
        workspace_id: ws,
        owner_email: "ada@example.com",
        claude_calls_month: 1,
        cost_month_micro_usd: 70,
      },
    ]);
  });

  it("removes a sandbox: members go, data stays, and it cannot come back", async () => {
    await call("select app.admin_update_sandbox($1, $2, 'remove', null)", [operator, ws]);
    expect((await db.query("select 1 from members where workspace_id = $1", [ws])).rows).toEqual(
      [],
    );
    expect(
      (await db.query("select 1 from agents where workspace_id = $1", [ws])).rows,
    ).toHaveLength(2);
    expect(
      await call("select app.admin_update_sandbox($1, $2, 'resume', null) as ok", [operator, ws]),
    ).toEqual([{ ok: false }]);
  });

  it("keeps the admin log append-only", async () => {
    await expect(db.query("delete from admin_actions")).rejects.toThrow();
    await expect(db.query("update claude_calls set ok = false")).rejects.toThrow();
  });
});
