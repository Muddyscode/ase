/**
 * Migration 0021: five roles, approval limits and invitations (ADR 0016
 * rules 5 to 10; ADR 0017).
 */
import { createHash, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import { beforeAll, describe, expect, it } from "vitest";
import { loadMigrations, migrate } from "./migrate";
import { as, freshDatabase, MIGRATIONS_DIR, pgliteTarget } from "./test-support/pglite";
import { seedWorkspace, type SeededWorkspace } from "./test-support/seed";

let db: PGlite;
let biz: SeededWorkspace;
let home: SeededWorkspace;
const app = { kind: "app", workspaceId: null } as const;
const hashOf = (token: string) => createHash("sha256").update(token, "utf8").digest("hex");

async function user(): Promise<string> {
  const id = randomUUID();
  await db.query("insert into auth.users (id) values ($1)", [id]);
  return id;
}

async function inWorkspace<T>(workspaceId: string, sql: string, params: unknown[] = []) {
  return as(
    db,
    { kind: "app", workspaceId },
    async (tx) => (await tx.query<T>(sql, params)).rows,
    true,
  );
}

async function invite(
  ws: SeededWorkspace,
  email: string,
  role: string,
  limit: number | null,
  token: string,
): Promise<string> {
  const rows = await inWorkspace<{ id: string }>(
    ws.workspaceId,
    `insert into invitations (workspace_id, email, role, approval_limit_minor, token_hash, invited_by)
     values ($1, $2, $3, $4, $5, $6) returning id`,
    [ws.workspaceId, email, role, limit, hashOf(token), ws.ownerId],
  );
  const id = rows[0]?.id;
  if (id === undefined) throw new Error("no invitation");
  return id;
}

const accept = (token: string, userId: string, email: string) =>
  as(
    db,
    app,
    async (tx) =>
      (
        await tx.query<{ workspace_id: string; role: string }>(
          "select * from app.accept_invitation($1, $2, $3)",
          [token, userId, email],
        )
      ).rows,
    true,
  );

beforeAll(async () => {
  db = await freshDatabase();
  biz = await seedWorkspace(db, "Business");
  home = await seedWorkspace(db, "Household");
  await db.query("update workspaces set audience = 'business' where id = $1", [biz.workspaceId]);
  await db.query("update workspaces set audience = 'household' where id = $1", [home.workspaceId]);
});

describe("existing approvers", () => {
  it("get a ₦5,000,000 limit when the migration runs", async () => {
    const fresh = await PGlite.create();
    await fresh.exec(
      readFileSync(new URL("./test-support/supabase-standin.sql", import.meta.url), "utf8"),
    );
    const all = await loadMigrations(MIGRATIONS_DIR);
    const before = all.filter((m) => m.name < "0021");
    await migrate(pgliteTarget(fresh), before);
    const ws = randomUUID();
    const person = randomUUID();
    await fresh.query("insert into workspaces (id, name) values ($1, 'Old')", [ws]);
    await fresh.query("insert into auth.users (id) values ($1)", [person]);
    await fresh.query(
      "insert into members (workspace_id, user_id, role) values ($1, $2, 'approver')",
      [ws, person],
    );
    await migrate(pgliteTarget(fresh), all);
    const rows = await fresh.query("select role, approval_limit_minor from members");
    expect(rows.rows).toEqual([{ role: "approver", approval_limit_minor: 500000000 }]);
    await fresh.close();
  });
});

describe("roles and limits", () => {
  it.each(["payer", "finance_viewer", "developer"])("accepts a %s with no limit", async (role) => {
    const id = await user();
    await inWorkspace(
      biz.workspaceId,
      "insert into members (workspace_id, user_id, role) values ($1, $2, $3)",
      [biz.workspaceId, id, role],
    );
  });

  it.each([
    ["an unknown role", "'auditor'", "null"],
    ["an approver with no limit", "'approver'", "null"],
    ["a payer with a limit", "'payer'", "1000"],
    ["an approver with a zero limit", "'approver'", "0"],
  ])("refuses %s", async (_name, role, limit) => {
    const id = await user();
    await expect(
      inWorkspace(
        biz.workspaceId,
        `insert into members (workspace_id, user_id, role, approval_limit_minor)
         values ($1, $2, ${role}, ${limit})`,
        [biz.workspaceId, id],
      ),
    ).rejects.toThrow(/check constraint/);
  });

  it("lets the app change an approver's limit in its own workspace only", async () => {
    await inWorkspace(
      biz.workspaceId,
      "update members set approval_limit_minor = 100000000 where user_id = $1",
      [biz.approverId],
    );
    const changed = await inWorkspace(
      biz.workspaceId,
      "update members set approval_limit_minor = 1 where user_id = $1 returning id",
      [home.approverId],
    );
    expect(changed).toEqual([]);
  });
});

describe("the last owner", () => {
  it("cannot be removed", async () => {
    await expect(
      inWorkspace(biz.workspaceId, "delete from members where user_id = $1", [biz.ownerId]),
    ).rejects.toThrow(/at least one owner/);
  });

  it("cannot become another role", async () => {
    await expect(
      inWorkspace(biz.workspaceId, "update members set role = 'payer' where user_id = $1", [
        biz.ownerId,
      ]),
    ).rejects.toThrow(/at least one owner/);
  });

  it("can hand over once another owner exists", async () => {
    await inWorkspace(
      biz.workspaceId,
      "update members set role = 'owner', approval_limit_minor = null where user_id = $1",
      [biz.approverId],
    );
    await inWorkspace(
      biz.workspaceId,
      "update members set role = 'approver', approval_limit_minor = 500000000 where user_id = $1",
      [biz.ownerId],
    );
    const owners = await db.query(
      "select user_id from members where workspace_id = $1 and role = 'owner'",
      [biz.workspaceId],
    );
    expect(owners.rows).toEqual([{ user_id: biz.approverId }]);
  });

  it("may go when an operator removes a sandbox", async () => {
    const operator = await user();
    await db.query("insert into operators (user_id) values ($1)", [operator]);
    const sandbox = await seedWorkspace(db, "Sandbox");
    await db.query(
      "update workspaces set kind = 'sandbox', sandbox_status = 'active', daily_intent_limit = 50 where id = $1",
      [sandbox.workspaceId],
    );
    await as(
      db,
      app,
      (tx) =>
        tx.query("select app.admin_update_sandbox($1, $2, 'remove', null)", [
          operator,
          sandbox.workspaceId,
        ]),
      true,
    );
    const left = await db.query("select count(*)::int as n from members where workspace_id = $1", [
      sandbox.workspaceId,
    ]);
    expect(left.rows).toEqual([{ n: 0 }]);
  });
});

describe("a household", () => {
  it("refuses a second approver", async () => {
    const id = await user();
    await expect(
      inWorkspace(
        home.workspaceId,
        `insert into members (workspace_id, user_id, role, approval_limit_minor)
         values ($1, $2, 'approver', 1000)`,
        [home.workspaceId, id],
      ),
    ).rejects.toThrow(/one owner and at most one approver/);
  });

  it.each(["payer", "finance_viewer", "developer"])("refuses a %s", async (role) => {
    const id = await user();
    await expect(
      inWorkspace(
        home.workspaceId,
        "insert into members (workspace_id, user_id, role) values ($1, $2, $3)",
        [home.workspaceId, id, role],
      ),
    ).rejects.toThrow(/one owner and at most one approver/);
  });

  it("lets the owner and approver swap in one transaction", async () => {
    await inWorkspace(
      home.workspaceId,
      `update members set
         role = case role when 'owner' then 'approver' else 'owner' end,
         approval_limit_minor = case role when 'owner' then 500000000 else null end`,
    );
    const owners = await db.query(
      "select user_id from members where workspace_id = $1 and role = 'owner'",
      [home.workspaceId],
    );
    expect(owners.rows).toEqual([{ user_id: home.approverId }]);
  });

  it("cannot be chosen by a workspace that already has a bigger team", async () => {
    await expect(
      inWorkspace(biz.workspaceId, "update workspaces set audience = 'household' where id = $1", [
        biz.workspaceId,
      ]),
    ).rejects.toThrow(/one owner and at most one approver/);
  });
});

describe("invitations", () => {
  it("last exactly 7 days, whatever the insert says", async () => {
    const rows = await inWorkspace<{ days: number }>(
      biz.workspaceId,
      `insert into invitations (workspace_id, email, role, token_hash, invited_by, expires_at)
       values ($1, 'seven@example.com', 'payer', $2, $3, now() + interval '90 days')
       returning extract(epoch from expires_at - created_at) / 86400 as days`,
      [biz.workspaceId, hashOf("seven"), biz.approverId],
    );
    expect(Number(rows[0]?.days)).toBe(7);
  });

  it.each([
    ["an email with capitals", "Ada@Example.com", "payer", null],
    ["an approver with no limit", "nolimit@example.com", "approver", null],
    ["a payer with a limit", "payerlimit@example.com", "payer", 1000],
  ])("refuses %s", async (_name, email, role, limit) => {
    await expect(invite(biz, email, role, limit, randomUUID())).rejects.toThrow(/check constraint/);
  });

  it("allows only one open invitation per email", async () => {
    await invite(biz, "once@example.com", "payer", null, "once-1");
    await expect(invite(biz, "once@example.com", "developer", null, "once-2")).rejects.toThrow(
      /invitations_one_open_idx/,
    );
    await inWorkspace(
      biz.workspaceId,
      "update invitations set revoked_at = now() where email = 'once@example.com'",
    );
    await invite(biz, "once@example.com", "developer", null, "once-3");
  });

  it("are hidden from other workspaces and from people", async () => {
    const seen = await inWorkspace(home.workspaceId, "select * from invitations");
    expect(seen).toEqual([]);
    await expect(
      as(db, { kind: "member", userId: biz.approverId }, (tx) =>
        tx.query("select * from invitations"),
      ),
    ).rejects.toThrow(/permission denied/);
  });

  it("only change by being revoked or accepted", async () => {
    await expect(
      inWorkspace(biz.workspaceId, "update invitations set role = 'owner'"),
    ).rejects.toThrow(/permission denied/);
    await expect(db.query("update invitations set role = 'owner'")).rejects.toThrow(/only/);
    await expect(db.query("delete from invitations")).rejects.toThrow(/not allowed/);
  });

  describe("accepting", () => {
    let ada: string;

    beforeAll(async () => {
      ada = await user();
      await invite(biz, "ada@example.com", "approver", 250000000, "ada-token");
    });

    it("refuses the wrong token", async () => {
      await expect(accept("not-the-token", ada, "ada@example.com")).rejects.toThrow(
        /no such invitation/,
      );
    });

    it("refuses someone signed in with another email", async () => {
      await expect(accept("ada-token", ada, "eve@example.com")).rejects.toThrow(/another email/);
    });

    it("adds the member with the role and limit, ignoring case in the email", async () => {
      expect(await accept("ada-token", ada, " Ada@Example.com ")).toEqual([
        { workspace_id: biz.workspaceId, role: "approver" },
      ]);
      const rows = await db.query(
        "select role, approval_limit_minor from members where user_id = $1",
        [ada],
      );
      expect(rows.rows).toEqual([{ role: "approver", approval_limit_minor: 250000000 }]);
    });

    it("works only once", async () => {
      await expect(accept("ada-token", ada, "ada@example.com")).rejects.toThrow(/already used/);
    });

    it("refuses a revoked invitation", async () => {
      await invite(biz, "bo@example.com", "payer", null, "bo-token");
      await inWorkspace(
        biz.workspaceId,
        "update invitations set revoked_at = now() where email = 'bo@example.com'",
      );
      await expect(accept("bo-token", await user(), "bo@example.com")).rejects.toThrow(
        /no such invitation/,
      );
    });

    it("refuses an expired invitation", async () => {
      await db.query(
        `insert into invitations (workspace_id, email, role, token_hash, invited_by, created_at)
         values ($1, 'old@example.com', 'payer', $2, $3, now() - interval '8 days')`,
        [biz.workspaceId, hashOf("old-token"), biz.approverId],
      );
      await expect(accept("old-token", await user(), "old@example.com")).rejects.toThrow(/expired/);
    });

    it("refuses someone who is already a member", async () => {
      await invite(biz, "again@example.com", "payer", null, "again-token");
      await expect(accept("again-token", biz.ownerId, "again@example.com")).rejects.toThrow(
        /already a member/,
      );
    });

    it("cannot break a household's shape", async () => {
      await invite(home, "second@example.com", "approver", 1000, "second-token");
      await expect(accept("second-token", await user(), "second@example.com")).rejects.toThrow(
        /one owner and at most one approver/,
      );
    });
  });
});
