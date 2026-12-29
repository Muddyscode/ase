/**
 * ADR 0018, 4.4 against a real schema (PGlite, every migration, as ase_app):
 * the approval ladder and mandates, versioned, owners only.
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

const naira = (minor: string) => ({ minor, currency: "NGN" });
const mandateBody = {
  purpose: "Rider payouts and fuel",
  period: "month",
  budget: naira("50000000"),
  singleCap: naira("1000000"),
  approvalThreshold: naira("0"),
  maxRequestsPerHour: 30,
  allowNight: false,
};

describe("the approval ladder", () => {
  it("every workspace starts at version 1 with the defaults", async () => {
    const dev = await memberOfA("developer");
    const res = await call(dev, "GET", "/v1/ladder", undefined, a.workspaceId);
    expect(res.status).toBe(200);
    expect(v1.ladder.parse(await res.json())).toMatchObject({
      version: 1,
      singleApproverMax: naira("500000000"),
      nightStarts: "22:00",
      nightEnds: "06:00",
      timezone: "Africa/Lagos",
      bankChangeHoldHours: 24,
    });
  });

  it("an owner saves a new version; others can't", async () => {
    const body = {
      singleApproverMax: naira("200000000"),
      timezone: "Africa/Lagos",
      bankChangeHoldHours: 72,
    };
    const approver = await call(a.approverId, "PUT", "/v1/ladder", body, a.workspaceId);
    expect(approver.status).toBe(403);
    const res = await call(a.ownerId, "PUT", "/v1/ladder", body, a.workspaceId);
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ version: 2, bankChangeHoldHours: 72 });
    const again = await call(a.ownerId, "GET", "/v1/ladder", undefined, a.workspaceId);
    expect(await again.json()).toMatchObject({ version: 2 });
    const other = await call(b.ownerId, "GET", "/v1/ladder", undefined, b.workspaceId);
    expect(await other.json()).toMatchObject({ version: 1 });
  });

  it("refuses an unknown time zone (422), dollars and a hold out of range (400)", async () => {
    const ok = {
      singleApproverMax: naira("100"),
      timezone: "Africa/Lagos",
      bankChangeHoldHours: 24,
    };
    const zone = await call(
      a.ownerId,
      "PUT",
      "/v1/ladder",
      { ...ok, timezone: "Mars/Base" },
      a.workspaceId,
    );
    expect(zone.status).toBe(422);
    const usd = { ...ok, singleApproverMax: { minor: "100", currency: "USD" } };
    expect((await call(a.ownerId, "PUT", "/v1/ladder", usd, a.workspaceId)).status).toBe(400);
    const hold = await call(
      a.ownerId,
      "PUT",
      "/v1/ladder",
      { ...ok, bankChangeHoldHours: 12 },
      a.workspaceId,
    );
    expect(hold.status).toBe(400);
    expect(await code(hold)).toBe("validation_failed");
  });
});

describe("mandates", () => {
  it("lists one rule set per agent and currency, every version newest first; not for developers", async () => {
    const viewer = await memberOfA("finance_viewer");
    const res = await call(viewer, "GET", "/v1/mandates", undefined, a.workspaceId);
    expect(res.status).toBe(200);
    const list = v1.mandatesResponse.parse(await res.json());
    // The seeded agent has a dollar rule set (v1) and a naira one (v2): two
    // rule sets, not one replacing the other. Every workspace also has the
    // payments desk's agent (migration 0028), with one of each too.
    const ops = list.items.filter((i) => i.agentId === a.agentId);
    expect(ops.map((i) => i.current.budget.currency).sort()).toEqual(["NGN", "USD"]);
    const naira = ops.find((i) => i.current.budget.currency === "NGN");
    expect(naira).toMatchObject({
      agentId: a.agentId,
      agentName: "Ops agent",
      current: { id: a.ngnMandateId, version: 2, allowNight: true },
    });
    expect(naira!.versions.map((v) => v.version)).toEqual([2]);
    const dollars = ops.find((i) => i.current.budget.currency === "USD");
    expect(dollars?.current).toMatchObject({ id: a.usdMandateId, version: 1 });
    const desk = list.items.filter((i) => i.agentName === "Payments desk");
    expect(desk.map((i) => i.current.budget.currency).sort()).toEqual(["NGN", "USD"]);
    const dev = await memberOfA("developer");
    expect((await call(dev, "GET", "/v1/mandates", undefined, a.workspaceId)).status).toBe(403);
  });

  it("an owner saves the next version; an old id, another workspace's id and bad amounts are refused", async () => {
    const payer = await memberOfA("payer");
    const path = `/v1/mandates/${a.ngnMandateId}`;
    expect((await call(payer, "PUT", path, mandateBody, a.workspaceId)).status).toBe(403);
    const res = await call(a.ownerId, "PUT", path, mandateBody, a.workspaceId);
    expect(res.status).toBe(200);
    const saved = v1.mandateVersion.parse(await res.json());
    expect(saved).toMatchObject({
      version: 3,
      period: "month",
      allowNight: false,
      approvalThreshold: naira("0"),
    });
    expect(saved.id).not.toBe(a.ngnMandateId);

    const stale = await call(a.ownerId, "PUT", path, mandateBody, a.workspaceId);
    expect(stale.status).toBe(409);
    expect(errorResponse.parse(await stale.json()).error.details).toEqual({ newestVersion: 3 });

    const elsewhere = await call(b.ownerId, "PUT", path, mandateBody, b.workspaceId);
    expect(elsewhere.status).toBe(404);
    expect(
      (await call(a.ownerId, "PUT", "/v1/mandates/nope", mandateBody, a.workspaceId)).status,
    ).toBe(404);

    const inverted = { ...mandateBody, singleCap: naira("60000000") };
    const bad = await call(a.ownerId, "PUT", `/v1/mandates/${saved.id}`, inverted, a.workspaceId);
    expect(bad.status).toBe(400);
    const dollars = {
      ...mandateBody,
      budget: { minor: "100000", currency: "USD" },
      singleCap: { minor: "1000", currency: "USD" },
      approvalThreshold: { minor: "0", currency: "USD" },
    };
    const rails = await call(a.ownerId, "PUT", `/v1/mandates/${saved.id}`, dollars, a.workspaceId);
    expect(rails.status).toBe(422);
    expect(await code(rails)).toBe("validation_failed");
  });

  it("a revoked mandate stays revoked", async () => {
    await db.query("update mandates set revoked_at = now() where id = $1", [b.ngnMandateId]);
    const res = await call(
      b.ownerId,
      "PUT",
      `/v1/mandates/${b.ngnMandateId}`,
      mandateBody,
      b.workspaceId,
    );
    expect(res.status).toBe(409);
  });
});
