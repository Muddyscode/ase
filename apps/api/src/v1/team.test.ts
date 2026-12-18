/**
 * ADR 0018, 4.3 against a real schema (PGlite, every migration, as ase_app):
 * the team, roles and limits, and invitations from link to membership.
 */
import type { Clock } from "@ase/application";
import { supabaseTokenVerifier } from "@ase/adapters";
import { errorResponse, v1 } from "@ase/contracts";
import { freshDatabase, seedWorkspace, type SeededWorkspace } from "@ase/db/test-support";
import { instant } from "@ase/domain";
import type { PGlite } from "@electric-sql/pglite";
import type { Hono } from "hono";
import { SignJWT, createLocalJWKSet, exportJWK, generateKeyPair } from "jose";
import { randomUUID } from "node:crypto";
import { beforeAll, describe, expect, it } from "vitest";
import { createApp } from "../create-app.js";
import { buildDeps } from "../deps.js";
import { fakeChecker } from "../test-support/fake-checker.js";
import { pgliteDatabase } from "../test-support/pglite-database.js";

const PROJECT = "https://abcdefghijklmnopqrst.supabase.co";
// Wednesday 2 December 2026, 12:00 in Lagos.
const now = Date.UTC(2026, 11, 2, 11, 0);
const clock: Clock = { now: () => instant(now) };

let db: PGlite;
let app: Hono;
let a: SeededWorkspace;
let b: SeededWorkspace;
let sign: (sub: string) => Promise<string>;

async function call(
  user: string,
  method: string,
  path: string,
  body?: unknown,
  workspace?: string,
): Promise<Response> {
  const headers = new Headers({ authorization: `Bearer ${await sign(user)}` });
  if (workspace !== undefined) headers.set(v1.WORKSPACE_HEADER, workspace);
  if (body !== undefined) headers.set("content-type", "application/json");
  return app.request(path, {
    method,
    headers,
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
}

const code = async (res: Response) => errorResponse.parse(await res.json()).error.code;

/** A new member of workspace A with the given role. */
async function memberOfA(
  role: "payer" | "finance_viewer" | "developer" | "owner",
): Promise<string> {
  const id = randomUUID();
  await db.query("insert into auth.users (id) values ($1)", [id]);
  await db.query("insert into members (workspace_id, user_id, role) values ($1, $2, $3)", [
    a.workspaceId,
    id,
    role,
  ]);
  return id;
}

beforeAll(async () => {
  db = await freshDatabase();
  a = await seedWorkspace(db, "Kola Foods");
  b = await seedWorkspace(db, "Workspace B");
  await db.query(
    `update auth.users set email = 'kola@example.com',
       raw_user_meta_data = '{"full_name": "Kola Adeyemi"}' where id = $1`,
    [a.ownerId],
  );
  const keys = await generateKeyPair("ES256", { extractable: true });
  const jwk = { ...(await exportJWK(keys.publicKey)), kid: "t1", alg: "ES256" };
  sign = (sub) =>
    new SignJWT({ role: "authenticated" })
      .setProtectedHeader({ alg: "ES256", kid: "t1" })
      .setSubject(sub)
      .setIssuer(`${PROJECT}/auth/v1`)
      .setAudience("authenticated")
      .setIssuedAt()
      .setExpirationTime("10m")
      .sign(keys.privateKey);
  const tokens = supabaseTokenVerifier({
    projectUrl: PROJECT,
    keys: createLocalJWKSet({ keys: [jwk] }),
  });
  app = createApp(buildDeps(pgliteDatabase(db), { clock, checker: fakeChecker(), tokens }));
});

async function newPerson(email: string): Promise<string> {
  const id = randomUUID();
  await db.query("insert into auth.users (id, email) values ($1, $2)", [id, email]);
  return id;
}

const tokenOf = (link: string) => link.slice(link.indexOf("#") + 1);

describe("GET /v1/members", () => {
  it("lists the team with names, and emails for owners only", async () => {
    const owner = v1.membersResponse.parse(
      await (await call(a.ownerId, "GET", "/v1/members", undefined, a.workspaceId)).json(),
    );
    expect(owner.items.map((m) => m.role)).toEqual(["owner", "approver"]);
    expect(owner.items[0]).toMatchObject({ name: "Kola Adeyemi", email: "kola@example.com" });
    expect(owner.items[1]?.approvalLimit).toEqual({ minor: "500000000", currency: "NGN" });
    const approver = v1.membersResponse.parse(
      await (await call(a.approverId, "GET", "/v1/members")).json(),
    );
    expect(approver.items.every((m) => m.email === null)).toBe(true);
  });
});

describe("PATCH and DELETE /v1/members/{userId}", () => {
  it("an owner changes a role and limit, and the log says so", async () => {
    const payer = await memberOfA("payer");
    const res = await call(
      a.ownerId,
      "PATCH",
      `/v1/members/${payer}`,
      { role: "approver", approvalLimit: { minor: "100000000", currency: "NGN" } },
      a.workspaceId,
    );
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ role: "approver" });
    const log = await db.query<{ action: string; actor_id: string }>(
      "select action, actor_id from workspace_events where subject_id = $1 order by seq desc limit 1",
      [payer],
    );
    expect(log.rows[0]).toEqual({ action: "change_member", actor_id: a.ownerId });
  });

  it("refuses an approver without a limit, a non-owner, a stranger and the last owner", async () => {
    const payer = await memberOfA("payer");
    const noLimit = await call(
      a.ownerId,
      "PATCH",
      `/v1/members/${payer}`,
      { role: "approver" },
      a.workspaceId,
    );
    expect(noLimit.status).toBe(400);
    const notOwner = await call(a.approverId, "PATCH", `/v1/members/${payer}`, {
      role: "developer",
    });
    expect(notOwner.status).toBe(403);
    const stranger = await call(
      a.ownerId,
      "PATCH",
      `/v1/members/${randomUUID()}`,
      { role: "payer" },
      a.workspaceId,
    );
    expect(stranger.status).toBe(404);
    const last = await call(
      a.ownerId,
      "PATCH",
      `/v1/members/${a.ownerId}`,
      { role: "payer" },
      a.workspaceId,
    );
    expect(last.status).toBe(409);
    const remove = await call(
      a.ownerId,
      "DELETE",
      `/v1/members/${a.ownerId}`,
      undefined,
      a.workspaceId,
    );
    expect(remove.status).toBe(409);
  });

  it("an owner removes a member", async () => {
    const dev = await memberOfA("developer");
    const res = await call(a.ownerId, "DELETE", `/v1/members/${dev}`, undefined, a.workspaceId);
    expect(res.status).toBe(204);
    const left = await db.query("select 1 from members where user_id = $1", [dev]);
    expect(left.rows).toHaveLength(0);
  });
});

describe("invitations", () => {
  it("an owner invites, gets a link once, and the person joins with it", async () => {
    const res = await call(
      a.ownerId,
      "POST",
      "/v1/invitations",
      { email: "Ngozi@Example.com", role: "payer" },
      a.workspaceId,
    );
    expect(res.status).toBe(201);
    const made = v1.createInvitationResponse.parse(await res.json());
    expect(made.invitation.email).toBe("ngozi@example.com");
    expect(made.link.startsWith("http://localhost:3000/invite#")).toBe(true);
    const stored = await db.query<{ token_hash: string }>(
      "select token_hash from invitations where id = $1",
      [made.invitation.id],
    );
    expect(stored.rows[0]?.token_hash).not.toContain(tokenOf(made.link));

    const list = await call(a.ownerId, "GET", "/v1/invitations", undefined, a.workspaceId);
    expect(JSON.stringify(await list.json())).not.toContain(tokenOf(made.link));

    const ngozi = await newPerson("ngozi@example.com");
    const accepted = await call(ngozi, "POST", "/v1/invitations/accept", {
      token: tokenOf(made.link),
    });
    expect(accepted.status).toBe(200);
    expect(await accepted.json()).toEqual({ workspaceId: a.workspaceId, role: "payer" });
    const again = await call(ngozi, "POST", "/v1/invitations/accept", {
      token: tokenOf(made.link),
    });
    expect(again.status).toBe(410);
  });

  it("answers the same 410 for another email, a wrong token and a revoked one", async () => {
    const made = v1.createInvitationResponse.parse(
      await (
        await call(
          a.ownerId,
          "POST",
          "/v1/invitations",
          { email: "tunde@example.com", role: "developer" },
          a.workspaceId,
        )
      ).json(),
    );
    const other = await newPerson("someone@example.com");
    const wrongEmail = await call(other, "POST", "/v1/invitations/accept", {
      token: tokenOf(made.link),
    });
    const wrongToken = await call(other, "POST", "/v1/invitations/accept", {
      token: "x".repeat(43),
    });
    expect([wrongEmail.status, wrongToken.status]).toEqual([410, 410]);
    expect(await code(wrongEmail)).toBe("invitation_invalid");

    const revoke = await call(
      a.ownerId,
      "DELETE",
      `/v1/invitations/${made.invitation.id}`,
      undefined,
      a.workspaceId,
    );
    expect(revoke.status).toBe(204);
    const tunde = await newPerson("tunde@example.com");
    const late = await call(tunde, "POST", "/v1/invitations/accept", { token: tokenOf(made.link) });
    expect(late.status).toBe(410);
    const twice = await call(
      a.ownerId,
      "DELETE",
      `/v1/invitations/${made.invitation.id}`,
      undefined,
      a.workspaceId,
    );
    expect(twice.status).toBe(404);
  });

  it("inviting the same email again replaces the open invitation", async () => {
    const first = v1.createInvitationResponse.parse(
      await (
        await call(
          a.ownerId,
          "POST",
          "/v1/invitations",
          { email: "ada@example.com", role: "payer" },
          a.workspaceId,
        )
      ).json(),
    );
    const second = v1.createInvitationResponse.parse(
      await (
        await call(
          a.ownerId,
          "POST",
          "/v1/invitations",
          { email: "ada@example.com", role: "developer" },
          a.workspaceId,
        )
      ).json(),
    );
    const open = (await (
      await call(a.ownerId, "GET", "/v1/invitations", undefined, a.workspaceId)
    ).json()) as {
      items: { id: string }[];
    };
    const ids = open.items.map((i) => i.id);
    expect(ids).toContain(second.invitation.id);
    expect(ids).not.toContain(first.invitation.id);
  });

  it("refuses someone already in the team, and anyone but an owner", async () => {
    const dup = await call(
      a.ownerId,
      "POST",
      "/v1/invitations",
      { email: "kola@example.com", role: "payer" },
      a.workspaceId,
    );
    expect(dup.status).toBe(409);
    const notOwner = await call(a.approverId, "POST", "/v1/invitations", {
      email: "z@example.com",
      role: "payer",
    });
    expect(notOwner.status).toBe(403);
    expect((await call(a.approverId, "GET", "/v1/invitations")).status).toBe(403);
  });

  it("keeps a household to one owner and one approver", async () => {
    await db.query("update workspaces set audience = 'household' where id = $1", [b.workspaceId]);
    const res = await call(b.ownerId, "POST", "/v1/invitations", {
      email: "third@example.com",
      role: "payer",
    });
    expect(res.status).toBe(409);
  });
});
