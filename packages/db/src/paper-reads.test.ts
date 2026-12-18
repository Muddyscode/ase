/**
 * Migration 0037: reading uploaded papers in the worker (ADR 0016 rules 27
 * and 28; ADR 0018, 4.11).
 */
import { createHash, randomUUID } from "node:crypto";
import { PGlite } from "@electric-sql/pglite";
import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { as, freshDatabase } from "./test-support/pglite";
import { seedWorkspace, type SeededWorkspace } from "./test-support/seed";

let db: PGlite;
let a: SeededWorkspace;
let b: SeededWorkspace;
let payerA: string;
let payerB: string;

const sha = (text: string) => createHash("sha256").update(text).digest("hex");
const NOW = "2026-12-18T10:00:00Z";
const LATER = "2026-12-18T10:05:00Z";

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

const inWs = <T>(ws: SeededWorkspace, sql: string, params: unknown[] = []) =>
  as(
    db,
    { kind: "app", workspaceId: ws.workspaceId },
    async (tx) => (await tx.query<T>(sql, params)).rows,
    true,
  );

const app = <T>(sql: string, params: unknown[] = []) =>
  as(
    db,
    { kind: "app", workspaceId: a.workspaceId },
    async (tx) => (await tx.query<T>(sql, params)).rows,
    true,
  );

async function upload(ws: SeededWorkspace, by: string, arrived = true) {
  const id = randomUUID();
  await inWs(
    ws,
    `insert into documents (id, workspace_id, kind, file_name, mime, size_bytes, sha256,
       storage_path, uploaded_by)
     values ($1, $2, 'invoice', 'Invoice 4821.pdf', 'application/pdf', 2048, $3, $4, $5)`,
    [id, ws.workspaceId, sha(id), `${ws.workspaceId}/${id}`, by],
  );
  if (arrived) await inWs(ws, "update documents set uploaded_at = now() where id = $1", [id]);
  return id;
}

interface Claimed {
  id: string;
  workspace_id: string;
  kind: string;
  mime: string;
  size_bytes: number;
  sha256: string;
  storage_path: string;
  attempts: number;
}

const claim = (limit = 10, now = NOW) =>
  app<Claimed>("select * from app.claim_paper_reads($1, 60000, $2::timestamptz)", [limit, now]);

const finish = (id: string, outcome: string, suggestion: unknown = null, retryAt = LATER) =>
  app("select app.paper_read_finished($1, $2, $3::jsonb, $4::timestamptz)", [
    id,
    outcome,
    suggestion === null ? null : JSON.stringify(suggestion),
    retryAt,
  ]);

const row = async (id: string) =>
  (
    await db.query<{
      extraction_status: string;
      suggestion: unknown;
      read_attempts: number;
      read_leased_until: string | null;
    }>(
      `select extraction_status, suggestion, read_attempts, read_leased_until
       from documents where id = $1`,
      [id],
    )
  ).rows[0]!;

const due = async (now = NOW) =>
  (await app<{ due: boolean }>("select app.paper_reads_due($1::timestamptz) as due", [now]))[0]!
    .due;

beforeAll(async () => {
  db = await freshDatabase();
  a = await seedWorkspace(db, "Reads A");
  b = await seedWorkspace(db, "Reads B");
  payerA = await person(a, "payer");
  payerB = await person(b, "payer");
});

// Each test starts with nothing to read.
beforeEach(async () => {
  await db.query(
    "update documents set extraction_status = 'failed' where extraction_status = 'pending' and uploaded_at is not null",
  );
});

describe("claiming papers to read", () => {
  it("claims arrived papers from every workspace, with what the reader needs", async () => {
    const one = await upload(a, payerA);
    const two = await upload(b, payerB);
    const claimed = await claim();
    expect(claimed.map((c) => c.id).sort()).toEqual([one, two].sort());
    const first = claimed.find((c) => c.id === one)!;
    expect(first).toMatchObject({
      workspace_id: a.workspaceId,
      kind: "invoice",
      mime: "application/pdf",
      size_bytes: 2048,
      sha256: sha(one),
      storage_path: `${a.workspaceId}/${one}`,
      attempts: 1,
    });
  });

  it("does not claim a paper whose file has not arrived", async () => {
    const waiting = await upload(a, payerA, false);
    expect((await claim()).map((c) => c.id)).not.toContain(waiting);
    expect(await due()).toBe(false);
  });

  it("does not claim a leased paper until the lease runs out", async () => {
    const id = await upload(a, payerA);
    expect(await due()).toBe(true);
    expect((await claim()).map((c) => c.id)).toEqual([id]);
    expect(await claim()).toEqual([]);
    expect(await due()).toBe(false);
    // 60 s lease, one minute and a bit later it is free again.
    const again = await claim(10, "2026-12-18T10:01:01Z");
    expect(again.map((c) => [c.id, c.attempts])).toEqual([[id, 2]]);
  });

  it("claims at most the limit asked, and never more than ten", async () => {
    for (let i = 0; i < 12; i++) await upload(a, payerA);
    expect(await claim(2)).toHaveLength(2);
    expect(await claim(100)).toHaveLength(10);
  });
});

describe("how a read ends", () => {
  it("done writes the suggestion and drops the lease", async () => {
    const id = await upload(a, payerA);
    await claim();
    await finish(id, "done", { supplier: "Kola Prints" });
    expect(await row(id)).toMatchObject({
      extraction_status: "done",
      suggestion: { supplier: "Kola Prints" },
      read_leased_until: null,
    });
  });

  it("skipped_cap and failed end the read without a suggestion", async () => {
    const capped = await upload(a, payerA);
    const broken = await upload(a, payerA);
    await claim();
    await finish(capped, "skipped_cap");
    await finish(broken, "failed");
    expect(await row(capped)).toMatchObject({ extraction_status: "skipped_cap", suggestion: null });
    expect(await row(broken)).toMatchObject({ extraction_status: "failed", suggestion: null });
  });

  it("retry waits until the time given, and the third try ends as failed", async () => {
    const id = await upload(a, payerA);
    await claim();
    await finish(id, "retry", null, LATER);
    expect((await row(id)).extraction_status).toBe("pending");
    expect(await due("2026-12-18T10:04:00Z")).toBe(false);
    expect(await claim(10, "2026-12-18T10:04:00Z")).toEqual([]);
    expect((await claim(10, LATER)).map((c) => c.attempts)).toEqual([2]);
    await finish(id, "retry", null, "2026-12-18T10:10:00Z");
    expect((await claim(10, "2026-12-18T10:10:00Z")).map((c) => c.attempts)).toEqual([3]);
    await finish(id, "retry", null, "2026-12-18T10:20:00Z");
    expect((await row(id)).extraction_status).toBe("failed");
  });

  it("a paper put back to pending gets three new tries", async () => {
    const id = await upload(a, payerA);
    await claim();
    await finish(id, "skipped_cap");
    await app("update documents set extraction_status = 'pending' where id = $1", [id]);
    expect(await row(id)).toMatchObject({ read_attempts: 0, read_leased_until: null });
    expect((await claim()).map((c) => c.attempts)).toEqual([1]);
  });

  it("a finished paper is left alone", async () => {
    const id = await upload(a, payerA);
    await claim();
    await finish(id, "done", { supplier: "Kola Prints" });
    await finish(id, "failed");
    await finish(id, "done", { supplier: "Someone else" });
    expect(await row(id)).toMatchObject({
      extraction_status: "done",
      suggestion: { supplier: "Kola Prints" },
    });
  });

  it("refuses an unknown outcome", async () => {
    const id = await upload(a, payerA);
    await expect(finish(id, "maybe")).rejects.toThrow(/unknown read outcome/);
  });
});

describe("who may touch the read columns", () => {
  it("the API's role cannot set tries or leases itself", async () => {
    const id = await upload(a, payerA);
    await expect(app("update documents set read_attempts = 3 where id = $1", [id])).rejects.toThrow(
      /permission denied/,
    );
    await expect(
      app("update documents set read_leased_until = now() where id = $1", [id]),
    ).rejects.toThrow(/permission denied/);
  });

  it("an insert cannot start with tries used", async () => {
    const id = randomUUID();
    await app(
      `insert into documents (id, workspace_id, kind, file_name, mime, size_bytes, sha256,
         storage_path, uploaded_by, read_attempts, read_leased_until)
       values ($1, $2, 'receipt', 'r.png', 'image/png', 10, $3, $4, $5, 3, now())`,
      [id, a.workspaceId, sha(id), `${a.workspaceId}/${id}`, payerA],
    );
    expect(await row(id)).toMatchObject({ read_attempts: 0, read_leased_until: null });
  });
});
