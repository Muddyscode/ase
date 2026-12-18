/**
 * Uploads (ADR 0018, 4.6; migrations 0024 and 0034) against a real schema.
 * A small storage.objects stand-in plays Supabase's bucket, so "done" can
 * be checked; it is not Supabase Storage itself.
 */
import type { Clock } from "@ase/application";
import { supabaseTokenVerifier, systemTimer } from "@ase/adapters";
import { errorResponse, v1 } from "@ase/contracts";
import { freshDatabase, seedWorkspace, type SeededWorkspace } from "@ase/db/test-support";
import { instant } from "@ase/domain";
import { workerDeps } from "@ase/worker/wiring";
import type { PGlite } from "@electric-sql/pglite";
import type { Hono } from "hono";
import { SignJWT, createLocalJWKSet, exportJWK, generateKeyPair } from "jose";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { beforeAll, describe, expect, it } from "vitest";
import { createApp } from "../create-app.js";
import { buildDeps } from "../deps.js";
import { fakeChecker } from "../test-support/fake-checker.js";
import { pgliteDatabase } from "../test-support/pglite-database.js";

const PROJECT = "https://abcdefghijklmnopqrst.supabase.co";
const clock: Clock = { now: () => instant(Date.now()) };

let db: PGlite;
let app: Hono;
let ws: SeededWorkspace;
let other: SeededWorkspace;
let payer: string;
let viewer: string;
let developer: string;
let sign: (sub: string) => Promise<string>;

async function call(
  user: string,
  method: string,
  path: string,
  body?: unknown,
  workspace: SeededWorkspace = ws,
): Promise<Response> {
  const headers: Record<string, string> = {
    authorization: `Bearer ${await sign(user)}`,
    [v1.WORKSPACE_HEADER]: workspace.workspaceId,
  };
  if (body !== undefined) headers["content-type"] = "application/json";
  return app.request(path, {
    method,
    headers,
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
}

const code = async (res: Response) => errorResponse.parse(await res.json()).error;

async function join(role: string): Promise<string> {
  const id = randomUUID();
  await db.query("insert into auth.users (id) values ($1)", [id]);
  await db.query("insert into members (workspace_id, user_id, role) values ($1, $2, $3)", [
    ws.workspaceId,
    id,
    role,
  ]);
  return id;
}

const PDF = {
  kind: "invoice",
  fileName: "  march.pdf ",
  mime: "application/pdf",
  sizeBytes: 2048,
  sha256: "b".repeat(64),
};

async function started(user: string, body: unknown = PDF, workspace = ws) {
  const res = await call(user, "POST", "/v1/documents", body, workspace);
  expect(res.status).toBe(201);
  return v1.createDocumentResponse.parse(await res.json());
}

/** The browser's upload, as Supabase records it. */
const putFile = (path: string, size: number, mimetype: string) =>
  db.query("insert into storage.objects (bucket_id, name, metadata) values ('documents', $1, $2)", [
    path,
    JSON.stringify({ size, mimetype }),
  ]);

/** The reader finishing, as the worker will (unit 28). */
const readAs = (id: string, suggestion: Record<string, unknown> | null) =>
  db.query("update documents set extraction_status = 'done', suggestion = $2 where id = $1", [
    id,
    suggestion === null ? null : JSON.stringify(suggestion),
  ]);

async function arrived(user: string = payer) {
  const s = await started(user);
  await putFile(s.path, PDF.sizeBytes, PDF.mime);
  const res = await call(user, "POST", `/v1/documents/${s.id}/done`);
  expect(res.status).toBe(200);
  return s.id;
}

beforeAll(async () => {
  db = await freshDatabase();
  await db.exec(`
    create schema storage;
    create table storage.objects (id uuid primary key default gen_random_uuid(),
      bucket_id text not null, name text not null, metadata jsonb);
  `);
  ws = await seedWorkspace(db, "Kola Foods");
  other = await seedWorkspace(db, "Ada Stores");
  payer = await join("payer");
  viewer = await join("finance_viewer");
  developer = await join("developer");

  const keys = await generateKeyPair("ES256", { extractable: true });
  const jwk = { ...(await exportJWK(keys.publicKey)), kid: "t1", alg: "ES256" };
  sign = (sub) => {
    const nowS = Math.floor(Date.now() / 1000);
    return new SignJWT({ role: "authenticated" })
      .setProtectedHeader({ alg: "ES256", kid: "t1" })
      .setSubject(sub)
      .setIssuer(`${PROJECT}/auth/v1`)
      .setAudience("authenticated")
      .setIssuedAt(nowS - 60)
      .setExpirationTime(nowS + 600)
      .sign(keys.privateKey);
  };
  const tokens = supabaseTokenVerifier({
    projectUrl: PROJECT,
    keys: createLocalJWKSet({ keys: [jwk] }),
  });
  const pg = pgliteDatabase(db);
  const wired = workerDeps(pg, systemTimer, clock, {});
  app = createApp(
    buildDeps(pg, {
      clock,
      checker: fakeChecker(),
      tokens,
      execution: wired,
      receipts: wired.verify,
      env: { SUPABASE_URL: `${PROJECT}/` },
    }),
  );
});

describe("POST /v1/documents", () => {
  it("records the paper and says where the browser puts the file", async () => {
    const s = await started(payer);
    expect(s.path).toBe(`${ws.workspaceId}/${s.id}`);
    expect(s.uploadUrl).toBe(`${PROJECT}/storage/v1/object/documents/${s.path}`);
    expect(s.sameFile).toBe(0);
    const again = await started(ws.ownerId);
    expect(again.sameFile).toBe(1);
    const [row] = (
      await db.query<{ file_name: string; uploaded_at: string | null }>(
        "select file_name, uploaded_at from documents where id = $1",
        [s.id],
      )
    ).rows;
    expect(row).toEqual({ file_name: "march.pdf", uploaded_at: null });
  });

  it("is for owners, approvers and payers only, and never agent keys", async () => {
    for (const user of [viewer, developer]) {
      const res = await call(user, "POST", "/v1/documents", PDF);
      expect(res.status).toBe(403);
    }
    const twelve = randomBytes(9).toString("hex").slice(0, 12);
    const key = `ase_sk_${twelve}_${randomBytes(16).toString("hex")}`;
    await db.query(
      `insert into api_keys (workspace_id, agent_id, key_prefix, key_hash, environment, scopes)
       values ($1, $2, $3, $4, 'live', array['payments:create'])`,
      [ws.workspaceId, ws.agentId, `ase_${twelve}`, createHash("sha256").update(key).digest("hex")],
    );
    const res = await app.request("/v1/documents", {
      method: "POST",
      headers: { authorization: `Bearer ${key}`, "content-type": "application/json" },
      body: JSON.stringify(PDF),
    });
    expect(res.status).toBe(403);
  });

  it("keeps a payee list a CSV", async () => {
    const res = await call(payer, "POST", "/v1/documents", { ...PDF, kind: "payee_list" });
    expect(res.status).toBe(400);
    expect(await code(res)).toMatchObject({
      code: "validation_failed",
      details: { field: "mime" },
    });
    const bad = await call(payer, "POST", "/v1/documents", { ...PDF, sizeBytes: 0 });
    expect(bad.status).toBe(400);
  });
});

describe("POST /v1/documents/{id}/done", () => {
  it("waits for the file at the size and type given, then marks it arrived once", async () => {
    const s = await started(payer);
    const done = () => call(payer, "POST", `/v1/documents/${s.id}/done`);
    expect((await done()).status).toBe(409);
    await putFile(s.path, PDF.sizeBytes + 1, PDF.mime);
    expect((await done()).status).toBe(409);
    await putFile(`${other.workspaceId}/${s.id}`, PDF.sizeBytes, PDF.mime);
    expect((await done()).status).toBe(409);
    await putFile(s.path, PDF.sizeBytes, PDF.mime);
    const first = await done();
    expect(first.status).toBe(200);
    const item = v1.documentItem.parse(await first.json());
    expect(item).toMatchObject({ extractionStatus: "pending", reviewedAt: null });
    expect(item.uploadedAt).not.toBeNull();
    const second = v1.documentItem.parse(await (await done()).json());
    expect(second.uploadedAt).toBe(item.uploadedAt);
  });

  it("answers 404 for another workspace's paper or a bad id", async () => {
    const theirs = await started(other.ownerId, PDF, other);
    expect((await call(payer, "POST", `/v1/documents/${theirs.id}/done`)).status).toBe(404);
    expect((await call(payer, "POST", "/v1/documents/nope/done")).status).toBe(404);
    expect((await call(viewer, "POST", `/v1/documents/${theirs.id}/done`)).status).toBe(403);
  });
});

describe("GET /v1/documents", () => {
  it("pages newest first for everyone but developers", async () => {
    const res = await call(other.ownerId, "GET", "/v1/documents", undefined, other);
    const all = v1.documentsResponse.parse(await res.json());
    expect(all.items.length).toBeGreaterThanOrEqual(1);
    for (let i = 0; i < 3; i += 1) await started(payer);
    const first = v1.documentsResponse.parse(
      await (await call(viewer, "GET", "/v1/documents?limit=2")).json(),
    );
    expect(first.items).toHaveLength(2);
    expect(first.next).not.toBeNull();
    const second = v1.documentsResponse.parse(
      await (await call(viewer, "GET", `/v1/documents?limit=50&before=${first.next ?? ""}`)).json(),
    );
    const ids = [...first.items, ...second.items].map((d) => d.id);
    expect(new Set(ids).size).toBe(ids.length);
    const times = [...first.items, ...second.items].map((d) => d.createdAt);
    expect([...times].sort().reverse()).toEqual(times);
    expect((await call(developer, "GET", "/v1/documents")).status).toBe(403);
    expect((await call(viewer, "GET", "/v1/documents?before=x")).status).toBe(400);
  });
});

describe("POST /v1/documents/{id}/review", () => {
  const review = (user: string, id: string, body: unknown) =>
    call(user, "POST", `/v1/documents/${id}/review`, body);

  it("keeps a reading a suggestion until a person accepts it (rule 27)", async () => {
    const s = await started(payer);
    expect((await review(payer, s.id, { accept: true })).status).toBe(409);
    const id = await arrived();
    expect((await review(payer, id, { accept: true })).status).toBe(409);
    await readAs(id, { payee: "Ade Oil", total: "120000" });
    expect((await review(viewer, id, { accept: true })).status).toBe(403);
    const res = await review(ws.ownerId, id, { accept: true });
    expect(res.status).toBe(200);
    expect(v1.documentItem.parse(await res.json())).toMatchObject({
      suggestion: { payee: "Ade Oil", total: "120000" },
      confirmed: { payee: "Ade Oil", total: "120000" },
    });
    const again = await review(ws.ownerId, id, { accept: false });
    expect(again.status).toBe(409);
    expect((await code(again)).message).toMatch(/already checked/);
  });

  it("takes the person's own version, or sets the reading aside", async () => {
    const mine = await arrived();
    await readAs(mine, { total: "120000" });
    const res = await review(payer, mine, { accept: false, corrected: { total: "100000" } });
    expect(v1.documentItem.parse(await res.json()).confirmed).toEqual({ total: "100000" });

    const aside = await arrived();
    await readAs(aside, { total: "5" });
    const set = v1.documentItem.parse(await (await review(payer, aside, { accept: false })).json());
    expect(set.confirmed).toBeNull();
    expect(set.reviewedAt).not.toBeNull();

    const failed = await arrived();
    await db.query("update documents set extraction_status = 'failed' where id = $1", [failed]);
    expect((await review(payer, failed, { accept: true })).status).toBe(409);
    const typed = await review(payer, failed, { accept: false, corrected: { total: "7" } });
    expect(v1.documentItem.parse(await typed.json()).confirmed).toEqual({ total: "7" });
  });

  it("refuses accepting and correcting at once", async () => {
    const id = await arrived();
    await readAs(id, { total: "1" });
    const res = await review(payer, id, { accept: true, corrected: { total: "2" } });
    expect(res.status).toBe(400);
  });
});
