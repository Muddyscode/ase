/**
 * Migration 0024: uploads (ADR 0016 rules 25 to 29; ADR 0017).
 */
import { createHash, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import { beforeAll, describe, expect, it } from "vitest";
import { loadMigrations, migrate } from "./migrate";
import { as, freshDatabase, MIGRATIONS_DIR, pgliteTarget } from "./test-support/pglite";
import { seedWorkspace, type SeededWorkspace } from "./test-support/seed";

let db: PGlite;
let a: SeededWorkspace;
let b: SeededWorkspace;
let payer: string;
let viewer: string;

const sha = (text: string) => createHash("sha256").update(text).digest("hex");
const MONTH = "2000-01-01T00:00:00Z";

async function person(ws: SeededWorkspace, role: string) {
  const id = randomUUID();
  await db.query("insert into auth.users (id) values ($1)", [id]);
  await db.query("insert into members (workspace_id, user_id, role) values ($1, $2, $3)", [
    ws.workspaceId,
    id,
    role,
  ]);
  return id;
}

const inA = <T>(sql: string, params: unknown[] = [], workspaceId = a.workspaceId) =>
  as(db, { kind: "app", workspaceId }, async (tx) => (await tx.query<T>(sql, params)).rows, true);

interface Paper {
  kind?: string;
  mime?: string;
  size?: number;
  by?: string;
  path?: (id: string, ws: string) => string;
  /** Mark the file as arrived in the bucket (0034), as the API does. */
  arrived?: boolean;
}

async function upload({
  kind = "invoice",
  mime = "application/pdf",
  size = 2048,
  by = payer,
  path = (id, ws) => `${ws}/${id}`,
  arrived = true,
}: Paper = {}) {
  const id = randomUUID();
  await inA(
    `insert into documents (id, workspace_id, kind, file_name, mime, size_bytes, sha256,
       storage_path, uploaded_by)
     values ($1, $2, $3, 'Invoice 4821.pdf', $4, $5, $6, $7, $8)`,
    [id, a.workspaceId, kind, mime, size, sha(id), path(id, a.workspaceId), by],
  );
  if (arrived) await inA("update documents set uploaded_at = now() where id = $1", [id]);
  return id;
}

const doc = async (id: string) =>
  (
    await db.query<{
      extraction_status: string;
      suggestion: unknown;
      reviewed_by: string | null;
      reviewed_at: string | null;
    }>(
      "select extraction_status, suggestion, reviewed_by, reviewed_at from documents where id = $1",
      [id],
    )
  ).rows[0];

beforeAll(async () => {
  db = await freshDatabase();
  a = await seedWorkspace(db, "Papers A");
  b = await seedWorkspace(db, "Papers B");
  payer = await person(a, "payer");
  viewer = await person(a, "finance_viewer");
});

describe("uploading a paper", () => {
  it("records it unread and unchecked, whatever the API sends", async () => {
    const id = randomUUID();
    await inA(
      `insert into documents (id, workspace_id, kind, file_name, mime, size_bytes, sha256,
         storage_path, uploaded_by, extraction_status, suggestion, reviewed_by, reviewed_at)
       values ($1, $2, 'receipt', 'Receipt.png', 'image/png', 900, $3, $4, $5, 'done',
         '{"amount_minor": 1}', $5, now())`,
      [id, a.workspaceId, sha(id), `${a.workspaceId}/${id}`, a.ownerId],
    );
    expect(await doc(id)).toEqual({
      extraction_status: "pending",
      suggestion: null,
      reviewed_by: null,
      reviewed_at: null,
    });
  });

  it("is for owners, approvers and payers only", async () => {
    await expect(upload({ by: a.approverId })).resolves.toBeTypeOf("string");
    await expect(upload({ by: viewer })).rejects.toThrow(/only an owner, approver or payer/);
    await expect(upload({ by: b.ownerId })).rejects.toThrow(/only an owner, approver or payer/);
  });

  it("takes PDF, PNG, JPG and CSV up to 10 MB", async () => {
    await expect(upload({ mime: "image/jpeg", size: 10 * 1024 * 1024 })).resolves.toBeDefined();
    await expect(upload({ size: 10 * 1024 * 1024 + 1 })).rejects.toThrow(/check constraint/);
    await expect(upload({ size: 0 })).rejects.toThrow(/check constraint/);
    await expect(upload({ mime: "image/gif" })).rejects.toThrow(/check constraint/);
    await expect(upload({ kind: "contract" })).rejects.toThrow(/check constraint/);
  });

  it("keeps CSV for payee lists and bank statements", async () => {
    await expect(upload({ kind: "payee_list", mime: "text/csv" })).resolves.toBeDefined();
    await expect(upload({ kind: "bank_statement", mime: "text/csv" })).resolves.toBeDefined();
    await expect(upload({ kind: "payee_list" })).rejects.toThrow(/check constraint/);
    await expect(upload({ kind: "invoice", mime: "text/csv" })).rejects.toThrow(/check constraint/);
  });

  it("stores the file in the workspace's own folder", async () => {
    await expect(upload({ path: (id) => `${b.workspaceId}/${id}` })).rejects.toThrow(
      /check constraint/,
    );
    await expect(upload({ path: (id, ws) => `${ws}/${id}.pdf` })).rejects.toThrow(
      /check constraint/,
    );
  });
});

describe("reading a paper", () => {
  const read = (id: string, status: string, suggestion: object | null = null) =>
    inA("update documents set extraction_status = $2, suggestion = $3 where id = $1", [
      id,
      status,
      suggestion === null ? null : JSON.stringify(suggestion),
    ]);

  it("finishes once with a suggestion", async () => {
    const id = await upload();
    await read(id, "done", { payee: "Ade Stores", amount_minor: 4500000 });
    expect((await doc(id))?.suggestion).toEqual({ payee: "Ade Stores", amount_minor: 4500000 });
    await expect(read(id, "pending")).rejects.toThrow(/cannot go from done to pending/);
    await expect(read(id, "done", { amount_minor: 1 })).rejects.toThrow(
      /written only when the read finishes/,
    );
  });

  it("can be tried again after a failure or at the cap", async () => {
    const id = await upload();
    await read(id, "skipped_cap");
    await read(id, "pending");
    await read(id, "failed");
    await read(id, "pending");
    await read(id, "done", {});
    expect((await doc(id))?.extraction_status).toBe("done");
  });

  it("carries no suggestion unless it is done", async () => {
    const id = await upload();
    await expect(read(id, "failed", { payee: "x" })).rejects.toThrow(
      /written only when the read finishes/,
    );
    await expect(read(id, "done", ["not", "an", "object"])).rejects.toThrow(/check constraint/);
  });

  it("never changes what was uploaded, and is never deleted", async () => {
    const id = await upload();
    await expect(inA("update documents set kind = 'receipt' where id = $1", [id])).rejects.toThrow(
      /permission denied/,
    );
    await expect(
      db.query("update documents set kind = 'receipt' where id = $1", [id]),
    ).rejects.toThrow(
      /only extraction_status, suggestion, reviewed_by, reviewed_at, uploaded_at, confirmed, read_attempts, read_leased_until may/,
    );
    await expect(db.query("delete from documents where id = $1", [id])).rejects.toThrow(
      /DELETE on documents is not allowed/,
    );
    await expect(inA("delete from documents where id = $1", [id])).rejects.toThrow(
      /permission denied|not allowed/,
    );
  });
});

describe("checking a paper", () => {
  const check = (id: string, by: string) =>
    inA("update documents set reviewed_by = $2, reviewed_at = '2000-01-01' where id = $1", [
      id,
      by,
    ]);

  it("happens once, after the read, by someone who may upload", async () => {
    const id = await upload();
    await expect(check(id, a.ownerId)).rejects.toThrow(/check constraint/);
    await inA("update documents set extraction_status = 'skipped_cap' where id = $1", [id]);
    await expect(check(id, viewer)).rejects.toThrow(/can check a paper/);
    await check(id, a.approverId);
    const row = await doc(id);
    expect(row?.reviewed_by).toBe(a.approverId);
    expect(new Date(String(row?.reviewed_at)).getFullYear()).toBeGreaterThan(2000);
    await expect(check(id, a.ownerId)).rejects.toThrow(/already checked/);
  });
});

describe("the file arriving (0034)", () => {
  const arrival = async (id: string) =>
    (
      await db.query<{ uploaded_at: string | null }>(
        "select uploaded_at from documents where id = $1",
        [id],
      )
    ).rows[0]?.uploaded_at;

  it("starts not arrived, whatever the API sends", async () => {
    const id = randomUUID();
    await inA(
      `insert into documents (id, workspace_id, kind, file_name, mime, size_bytes, sha256,
         storage_path, uploaded_by, uploaded_at, confirmed)
       values ($1, $2, 'invoice', 'x.pdf', 'application/pdf', 1, $3, $4, $5, now(), '{}')`,
      [id, a.workspaceId, sha(id), `${a.workspaceId}/${id}`, a.ownerId],
    );
    expect(await arrival(id)).toBeNull();
  });

  it("is read only once arrived, and arrives once by the database clock", async () => {
    const id = await upload({ arrived: false });
    await expect(
      inA("update documents set extraction_status = 'failed' where id = $1", [id]),
    ).rejects.toThrow(/only once it has arrived/);
    await inA("update documents set uploaded_at = '2000-01-01' where id = $1", [id]);
    expect(new Date(String(await arrival(id))).getFullYear()).toBeGreaterThan(2000);
    await expect(
      inA("update documents set uploaded_at = now() where id = $1", [id]),
    ).rejects.toThrow(/already arrived/);
  });

  it("keeps the person's own version, written only when they check it", async () => {
    const id = await upload();
    await inA("update documents set extraction_status = 'failed' where id = $1", [id]);
    await expect(
      inA('update documents set confirmed = \'{"payee": "Ade"}\' where id = $1', [id]),
    ).rejects.toThrow(/when a person checks/);
    await inA(
      `update documents set reviewed_by = $2, confirmed = '{"payee": "Ade"}' where id = $1`,
      [id, payer],
    );
    await expect(inA("update documents set confirmed = '{}' where id = $1", [id])).rejects.toThrow(
      /when a person checks/,
    );
  });

  it("can't confirm the file without Supabase Storage", async () => {
    const id = await upload({ arrived: false });
    const rows = await inA<{ ok: boolean }>("select app.document_file_arrived($1) as ok", [id]);
    expect(rows[0]?.ok).toBe(false);
  });
});

describe("who sees papers", () => {
  it("members of the workspace, and the API in its own workspace", async () => {
    await upload();
    const seen = async (userId: string) =>
      as(
        db,
        { kind: "member", userId },
        async (tx) =>
          (await tx.query<{ workspace_id: string }>("select workspace_id from documents")).rows,
      );
    const mine = await seen(viewer);
    expect(mine.length).toBeGreaterThan(0);
    expect(mine.every((r) => r.workspace_id === a.workspaceId)).toBe(true);
    expect(await seen(b.ownerId)).toEqual([]);
    expect(await inA("select id from documents", [], b.workspaceId)).toEqual([]);
  });

  it("people never write the table themselves", async () => {
    const id = randomUUID();
    await expect(
      as(db, { kind: "member", userId: a.ownerId }, (tx) =>
        tx.query(
          `insert into documents (id, workspace_id, kind, file_name, mime, size_bytes, sha256,
             storage_path, uploaded_by)
           values ($1, $2, 'invoice', 'x.pdf', 'application/pdf', 1, $3, $4, $5)`,
          [id, a.workspaceId, sha(id), `${a.workspaceId}/${id}`, a.ownerId],
        ),
      ),
    ).rejects.toThrow(/permission denied/);
  });
});

describe("the Claude cap", () => {
  const allowed = async () =>
    (await inA<{ ok: boolean }>("select app.document_read_allowed($1) as ok", [MONTH]))[0]?.ok;
  const record = (purpose: string, cost: number, workspaceId = a.workspaceId) =>
    inA(
      "select app.record_claude_call($1, 'claude-haiku-5-5', 100, 10, $2, true, $3)",
      [workspaceId, cost, purpose],
      workspaceId,
    );

  it("counts paper reads in live workspaces, not live payment checks", async () => {
    await db.query("update platform_settings set claude_monthly_limit_micro_usd = 1000");
    const before = (
      await db.query<{ spent: number }>("select app.claude_cap_spent($1) as spent", [MONTH])
    ).rows[0]?.spent;
    await record("intent_check", 600);
    expect(
      (await db.query<{ spent: number }>("select app.claude_cap_spent($1) as spent", [MONTH]))
        .rows[0]?.spent,
    ).toBe(before);
    expect(await allowed()).toBe(true);
    await record("document_read", 1000);
    expect(await allowed()).toBe(false);
    await db.query("update platform_settings set claude_monthly_limit_micro_usd = 10000000");
    expect(await allowed()).toBe(true);
    await db.query("update platform_settings set claude_checks_enabled = false");
    expect(await allowed()).toBe(false);
    await db.query("update platform_settings set claude_checks_enabled = true");
  });

  it("keeps the old call and its default purpose", async () => {
    await inA("select app.record_claude_call($1, 'claude-haiku-5-5', 1, 1, 1, true)", [
      a.workspaceId,
    ]);
    const rows = await db.query<{ purpose: string }>(
      "select purpose from claude_calls where cost_micro_usd = 1 order by created_at desc limit 1",
    );
    expect(rows.rows).toEqual([{ purpose: "intent_check" }]);
    await expect(record("chat", 1)).rejects.toThrow(/check constraint/);
  });
});

describe("the storage bucket", () => {
  let st: PGlite;
  let ws: SeededWorkspace;
  let other: SeededWorkspace;
  let stViewer: string;

  // A small stand-in for Supabase's storage schema, so the policies can be
  // exercised. It is not Supabase Storage itself: the real bucket is checked
  // on Supabase.
  beforeAll(async () => {
    st = await PGlite.create();
    await st.exec(
      readFileSync(new URL("./test-support/supabase-standin.sql", import.meta.url), "utf8"),
    );
    await st.exec(`
      create schema storage;
      create table storage.buckets (id text primary key, name text not null, public boolean,
        file_size_limit bigint, allowed_mime_types text[]);
      create table storage.objects (id uuid primary key default gen_random_uuid(),
        bucket_id text references storage.buckets (id), name text not null,
        owner uuid default auth.uid());
      alter table storage.objects enable row level security;
      grant usage on schema storage to authenticated;
      grant select, insert on storage.objects to authenticated;
    `);
    await migrate(pgliteTarget(st), await loadMigrations(MIGRATIONS_DIR));
    ws = await seedWorkspace(st, "Bucket A");
    other = await seedWorkspace(st, "Bucket B");
    stViewer = randomUUID();
    await st.query("insert into auth.users (id) values ($1)", [stViewer]);
    await st.query(
      "insert into members (workspace_id, user_id, role) values ($1, $2, 'finance_viewer')",
      [ws.workspaceId, stViewer],
    );
  });

  const put = (userId: string, name: string) =>
    as(
      st,
      { kind: "member", userId },
      (tx) =>
        tx.query("insert into storage.objects (bucket_id, name) values ('documents', $1)", [name]),
      true,
    );
  const list = (userId: string) =>
    as(st, { kind: "member", userId }, async (tx) =>
      (await tx.query<{ name: string }>("select name from storage.objects")).rows.map(
        (r) => r.name,
      ),
    );

  it("is private, 10 MB, and takes the four kinds of file", async () => {
    const rows = await st.query(
      "select public, file_size_limit, allowed_mime_types from storage.buckets",
    );
    expect(rows.rows).toEqual([
      {
        public: false,
        file_size_limit: 10485760,
        allowed_mime_types: ["application/pdf", "image/png", "image/jpeg", "text/csv"],
      },
    ]);
  });

  it("lets owners, approvers and payers upload into their workspace's folder only", async () => {
    const mine = `${ws.workspaceId}/${randomUUID()}`;
    await put(ws.ownerId, mine);
    await put(ws.approverId, `${ws.workspaceId}/${randomUUID()}`);
    await expect(put(stViewer, `${ws.workspaceId}/${randomUUID()}`)).rejects.toThrow(
      /row-level security/,
    );
    await expect(put(ws.ownerId, `${other.workspaceId}/${randomUUID()}`)).rejects.toThrow(
      /row-level security/,
    );
    await expect(put(ws.ownerId, `${ws.workspaceId}/notes.pdf`)).rejects.toThrow(
      /row-level security/,
    );
    await expect(put(ws.ownerId, `${ws.workspaceId}/a/${randomUUID()}`)).rejects.toThrow(
      /row-level security/,
    );
  });

  it("shows files to members of the workspace only", async () => {
    expect((await list(stViewer)).every((n) => n.startsWith(ws.workspaceId))).toBe(true);
    expect((await list(stViewer)).length).toBe(2);
    expect(await list(other.ownerId)).toEqual([]);
  });
});
