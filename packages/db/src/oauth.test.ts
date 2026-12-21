/**
 * Migration 0047: agents connect with OAuth (ADR 0019 (a), unit 60's rules).
 */
import { randomUUID } from "node:crypto";
import type { PGlite, Transaction } from "@electric-sql/pglite";
import { beforeAll, describe, expect, it } from "vitest";
import { as, freshDatabase } from "./test-support/pglite";
import { seedWorkspace, type SeededWorkspace } from "./test-support/seed";

let db: PGlite;
let sandbox: SeededWorkspace;
let live: SeededWorkspace;
let client: string;
let n = 0;

const hex = () => {
  n += 1;
  return n.toString(16).padStart(64, "0");
};
const prefix = () => `ase_oa_${String(++n).padStart(12, "0")}`;
const CHALLENGE = "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM";
const app = { kind: "app" as const, workspaceId: null };
const commit = <T>(fn: (tx: Transaction) => Promise<T>) => as(db, app, fn, true);
const one = async <T>(sql: string, params: unknown[]): Promise<T | undefined> =>
  (await commit((tx) => tx.query<T>(sql, params))).rows[0];

async function start(): Promise<string> {
  const r = await one<{ id: string }>(
    `select app.oauth_start($1, 'https://claude.ai/cb', $2, array['payments:create', 'receipts:read'],
       'st', 'https://ase.test/mcp') as id`,
    [client, CHALLENGE],
  );
  return r?.id ?? "";
}

async function approve(request: string, user: string, ws: string, budget = 10000, cap = 5000) {
  const code = hex();
  const key = prefix();
  const r = await one<{ redirect_uri: string; state: string }>(
    "select * from app.oauth_approve($1, $2, $3, $4, $5, $6, $7, $8)",
    [user, request, ws, budget, cap, code, key, hex()],
  );
  return { code, key, r };
}

async function redeem(code: string) {
  const access = hex();
  const refresh = hex();
  const r = await commit((tx) =>
    tx.query<{ key_id: string; scopes: string[] }>(
      "select * from app.oauth_redeem_code($1, $2, $3)",
      [code, access, refresh],
    ),
  );
  return { rows: r.rows, access, refresh };
}

const signIn = async (access: string) =>
  (
    await commit((tx) =>
      tx.query<{ agent_id: string; environment: string; scopes: string[] }>(
        "select * from app.oauth_authenticate($1)",
        [access],
      ),
    )
  ).rows;

const fails = async (p: Promise<unknown>, code: string) => {
  await expect(p).rejects.toMatchObject({ code });
};

beforeAll(async () => {
  db = await freshDatabase();
  sandbox = await seedWorkspace(db, "Sandbox Co");
  live = await seedWorkspace(db, "Live Co");
  await db.query(
    `update workspaces set kind = 'sandbox', sandbox_status = 'active', daily_intent_limit = 50
     where id = $1`,
    [sandbox.workspaceId],
  );
  const ok = await one<{ ok: boolean }>(
    "select app.oauth_register_client($1, 'Claude', array['https://claude.ai/cb'], $2) as ok",
    ["ase_cl_" + "a".repeat(24), "f".repeat(64)],
  );
  expect(ok?.ok).toBe(true);
  client =
    (await one<{ id: string }>("select id from app.oauth_client($1)", ["ase_cl_" + "a".repeat(24)]))
      ?.id ?? "";
});

describe("registering", () => {
  it("allows twenty from one address an hour", async () => {
    const from = "e".repeat(64);
    const answers: boolean[] = [];
    for (let i = 0; i < 21; i++) {
      const id = `ase_cl_${String(i).padStart(24, "b")}`;
      const r = await one<{ ok: boolean }>(
        "select app.oauth_register_client($1, 'x', array['https://a.b/c'], $2) as ok",
        [id, from],
      );
      answers.push(r?.ok ?? false);
    }
    expect(answers.filter(Boolean)).toHaveLength(20);
    expect(answers.at(-1)).toBe(false);
  });

  it("is not readable by people or the API directly", async () => {
    await fails(
      as(db, app, (tx) => tx.query("select * from oauth_clients")),
      "42501",
    );
  });
});

describe("approving", () => {
  it("makes an agent, a mandate where every payment waits for a person, and a key row", async () => {
    const request = await start();
    const shown = await one<{ client_name: string }>("select * from app.oauth_request($1)", [
      request,
    ]);
    expect(shown?.client_name).toBe("Claude");
    const { r, key } = await approve(request, sandbox.ownerId, sandbox.workspaceId);
    expect(r).toEqual({ redirect_uri: "https://claude.ai/cb", state: "st" });

    const k = (
      await db.query<{
        agent_id: string;
        scopes: string[];
        environment: string;
        limit_per_payment_minor: string;
      }>(
        "select agent_id, scopes, environment, limit_per_payment_minor from api_keys where key_prefix = $1",
        [key],
      )
    ).rows[0];
    expect(k).toMatchObject({
      scopes: ["payments:create", "receipts:read"],
      environment: "sandbox",
    });
    expect(String(k?.limit_per_payment_minor)).toBe("5000");
    const agent = (
      await db.query<{ name: string; key_prefix: string | null; connected_with_oauth: boolean }>(
        "select name, key_prefix, connected_with_oauth from agents where id = $1",
        [k?.agent_id],
      )
    ).rows[0];
    expect(agent).toEqual({ name: "Claude", key_prefix: null, connected_with_oauth: true });
    const m = (
      await db.query<{ currency: string; approval_threshold_minor: string; budget_minor: string }>(
        "select currency, approval_threshold_minor, budget_minor from mandates where agent_id = $1",
        [k?.agent_id],
      )
    ).rows[0];
    expect(m?.currency).toBe("USD");
    expect(String(m?.approval_threshold_minor)).toBe("0");
    expect(String(m?.budget_minor)).toBe("10000");
    // Answered once: the screen no longer shows it, and a second answer is refused.
    expect(await one("select * from app.oauth_request($1)", [request])).toBeUndefined();
    await fails(approve(request, sandbox.ownerId, sandbox.workspaceId), "P0001");
  });

  it("is an owner's to give, in an active sandbox only", async () => {
    await fails(approve(await start(), sandbox.approverId, sandbox.workspaceId), "42501");
    await fails(approve(await start(), live.ownerId, live.workspaceId), "P0001");
    await fails(approve(await start(), sandbox.ownerId, sandbox.workspaceId, 1000, 5000), "22023");
  });

  it("lists the owner's workspaces and which can be picked", async () => {
    const rows = (
      await commit((tx) =>
        tx.query<{ id: string; usable: boolean }>("select * from app.oauth_workspaces($1)", [
          sandbox.ownerId,
        ]),
      )
    ).rows;
    expect(rows).toEqual([expect.objectContaining({ id: sandbox.workspaceId, usable: true })]);
    expect(
      (
        await commit((tx) =>
          tx.query("select * from app.oauth_workspaces($1)", [sandbox.approverId]),
        )
      ).rows,
    ).toHaveLength(0);
  });

  it("can be denied, once", async () => {
    const request = await start();
    const r = await one<{ state: string }>("select * from app.oauth_deny($1, $2)", [
      randomUUID(),
      request,
    ]).catch(() => undefined);
    // A person who isn't in auth.users can't answer.
    expect(r).toBeUndefined();
    const denied = await one<{ state: string }>("select * from app.oauth_deny($1, $2)", [
      sandbox.ownerId,
      request,
    ]);
    expect(denied?.state).toBe("st");
    await fails(
      commit((tx) => tx.query("select * from app.oauth_deny($1, $2)", [sandbox.ownerId, request])),
      "P0002",
    );
  });
});

describe("tokens", () => {
  it("redeem a code once; a second try ends the connection", async () => {
    const { code } = await approve(await start(), sandbox.ownerId, sandbox.workspaceId);
    const first = await redeem(code);
    expect(first.rows[0]?.scopes).toEqual(["payments:create", "receipts:read"]);
    expect(await signIn(first.access)).toHaveLength(1);
    const second = await redeem(code);
    expect(second.rows).toHaveLength(0);
    expect(await signIn(first.access)).toHaveLength(0);
  });

  it("rotate, and a refresh token used twice ends the connection", async () => {
    const { code } = await approve(await start(), sandbox.ownerId, sandbox.workspaceId);
    const t = await redeem(code);
    const next = { access: hex(), refresh: hex() };
    const r = await commit((tx) =>
      tx.query("select * from app.oauth_refresh($1, $2, $3, $4)", [
        t.refresh,
        client,
        next.access,
        next.refresh,
      ]),
    );
    expect(r.rows).toHaveLength(1);
    expect(await signIn(next.access)).toHaveLength(1);
    const again = await commit((tx) =>
      tx.query("select * from app.oauth_refresh($1, $2, $3, $4)", [
        t.refresh,
        client,
        hex(),
        hex(),
      ]),
    );
    expect(again.rows).toHaveLength(0);
    expect(await signIn(next.access)).toHaveLength(0);
  });

  it("refuse another client's refresh token, without ending the connection", async () => {
    const { code } = await approve(await start(), sandbox.ownerId, sandbox.workspaceId);
    const t = await redeem(code);
    const r = await commit((tx) =>
      tx.query("select * from app.oauth_refresh($1, $2, $3, $4)", [
        t.refresh,
        randomUUID(),
        hex(),
        hex(),
      ]),
    );
    expect(r.rows).toHaveLength(0);
    expect(await signIn(t.access)).toHaveLength(1);
  });

  it("stop when the agent is disconnected", async () => {
    const { code, key } = await approve(await start(), sandbox.ownerId, sandbox.workspaceId);
    const t = await redeem(code);
    await db.query("update api_keys set revoked_at = now() where key_prefix = $1", [key]);
    expect(await signIn(t.access)).toHaveLength(0);
  });

  it("stop after an hour", async () => {
    const { code } = await approve(await start(), sandbox.ownerId, sandbox.workspaceId);
    const t = await redeem(code);
    await db.query(
      "update oauth_tokens set expires_at = now() - interval '1 second' where token_hash = $1",
      [t.access],
    );
    expect(await signIn(t.access)).toHaveLength(0);
  });
});
