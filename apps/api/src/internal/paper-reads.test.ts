/**
 * Reading uploaded papers on the worker tick (migration 0037; unit 30)
 * against a real schema, with Claude and the storage download faked.
 */
import type { Clock, FetchedFile, PaperReading } from "@ase/application";
import { systemTimer } from "@ase/adapters";
import { as, freshDatabase, seedWorkspace, type SeededWorkspace } from "@ase/db/test-support";
import { instant } from "@ase/domain";
import { workerDeps } from "@ase/worker/wiring";
import type { PGlite } from "@electric-sql/pglite";
import type { Hono } from "hono";
import { createHash, randomUUID } from "node:crypto";
import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createApp } from "../create-app.js";
import { buildDeps } from "../deps.js";
import { fakeChecker } from "../test-support/fake-checker.js";
import { pgliteDatabase } from "../test-support/pglite-database.js";

const TICK = "t".repeat(40);
const clock: Clock = { now: () => instant(Date.now()) };
const FILE = new TextEncoder().encode("%PDF-1.7 invoice from Kola Prints");
const SHA = createHash("sha256").update(FILE).digest("hex");

let db: PGlite;
let app: Hono;
let ws: SeededWorkspace;
let payer: string;
let file: FetchedFile = { kind: "file", bytes: FILE };
let reading: PaperReading = { kind: "read", fields: { supplierName: "Kola Prints" } };
let reads = 0;

const tick = async () =>
  (await (
    await app.request("/internal/worker/tick", {
      method: "POST",
      headers: { authorization: `Bearer ${TICK}` },
    })
  ).json()) as Record<string, number>;

async function arrived(): Promise<string> {
  const id = randomUUID();
  await as(
    db,
    { kind: "app", workspaceId: ws.workspaceId },
    async (tx) => {
      await tx.query(
        `insert into documents (id, workspace_id, kind, file_name, mime, size_bytes, sha256,
           storage_path, uploaded_by)
         values ($1, $2, 'invoice', 'Invoice.pdf', 'application/pdf', $3, $4, $5, $6)`,
        [id, ws.workspaceId, FILE.byteLength, SHA, `${ws.workspaceId}/${id}`, payer],
      );
      await tx.query("update documents set uploaded_at = now() where id = $1", [id]);
    },
    true,
  );
  return id;
}

const status = async (id: string) =>
  (
    await db.query<{ extraction_status: string; suggestion: unknown }>(
      "select extraction_status, suggestion from documents where id = $1",
      [id],
    )
  ).rows[0]!;

beforeAll(async () => {
  db = await freshDatabase();
  ws = await seedWorkspace(db, "Kola Foods");
  payer = randomUUID();
  await db.query("insert into auth.users (id) values ($1)", [payer]);
  await db.query("insert into members (workspace_id, user_id, role) values ($1, $2, 'payer')", [
    ws.workspaceId,
    payer,
  ]);
  const pg = pgliteDatabase(db);
  const wired = workerDeps(pg, systemTimer, clock, {});
  app = createApp(
    buildDeps(pg, {
      clock,
      checker: fakeChecker(),
      execution: wired,
      receipts: wired.verify,
      papers: {
        files: { fetch: () => Promise.resolve(file) },
        reader: {
          read: (_paper, _deadline, onUsage) => {
            reads += 1;
            onUsage({ model: "claude-haiku-5-5", inputTokens: 1000, outputTokens: 100 });
            return Promise.resolve(reading);
          },
        },
      },
    }),
    TICK,
  );
});

beforeEach(async () => {
  file = { kind: "file", bytes: FILE };
  reading = { kind: "read", fields: { supplierName: "Kola Prints" } };
  reads = 0;
  await db.query(
    "update platform_settings set claude_checks_enabled = true, claude_monthly_limit_micro_usd = 10000000000",
  );
  // claude_calls is append-only: each test reads only what it adds.
  await db.query(
    "update documents set extraction_status = 'failed' where extraction_status = 'pending'",
  );
});

describe("reading papers on the worker tick", () => {
  it("reads an arrived paper, stores the suggestion and counts the call", async () => {
    const id = await arrived();
    expect(await tick()).toMatchObject({ papersRead: 1, papersFailed: 0 });
    expect(await status(id)).toEqual({
      extraction_status: "done",
      suggestion: { supplierName: "Kola Prints" },
    });
    const calls = await db.query<{ purpose: string; cost_micro_usd: string }>(
      "select purpose, cost_micro_usd::text from claude_calls where workspace_id = $1",
      [ws.workspaceId],
    );
    expect(calls.rows).toEqual([{ purpose: "document_read", cost_micro_usd: "150" }]);
    // Nothing left: the next tick reads nothing.
    expect(await tick()).toMatchObject({ papersRead: 0 });
    expect(reads).toBe(1);
  });

  it("fails a paper whose file is not the one uploaded", async () => {
    const id = await arrived();
    file = { kind: "file", bytes: new TextEncoder().encode("%PDF-1.7 something else!!!!!!!!") };
    expect(await tick()).toMatchObject({ papersFailed: 1 });
    expect((await status(id)).extraction_status).toBe("failed");
    expect(reads).toBe(0);
  });

  it("skips papers once reads are switched off", async () => {
    const id = await arrived();
    await db.query("update platform_settings set claude_checks_enabled = false");
    expect(await tick()).toMatchObject({ papersSkipped: 1 });
    expect((await status(id)).extraction_status).toBe("skipped_cap");
  });

  it("skips papers once the month's cap is spent", async () => {
    const id = await arrived();
    // The first test's read has already spent 150 micro-dollars this month.
    await db.query("update platform_settings set claude_monthly_limit_micro_usd = 100");
    expect(await tick()).toMatchObject({ papersSkipped: 1 });
    expect((await status(id)).extraction_status).toBe("skipped_cap");
  });

  it("keeps a paper waiting when Claude has a passing problem", async () => {
    const id = await arrived();
    reading = { kind: "error", transient: true };
    expect(await tick()).toMatchObject({ papersRetrying: 1 });
    expect((await status(id)).extraction_status).toBe("pending");
    // Not due again for five minutes.
    expect(await tick()).toMatchObject({ papersRetrying: 0, papersRead: 0 });
  });
});

describe("without the keys", () => {
  it("leaves papers unread and the tick still answers", async () => {
    const pg = pgliteDatabase(db);
    const wired = workerDeps(pg, systemTimer, clock, {});
    const bare = createApp(
      buildDeps(pg, { clock, checker: fakeChecker(), execution: wired, receipts: wired.verify }),
      TICK,
    );
    const id = await arrived();
    const res = await bare.request("/internal/worker/tick", {
      method: "POST",
      headers: { authorization: `Bearer ${TICK}` },
    });
    expect(await res.json()).toMatchObject({ papersRead: 0, papersSkipped: 0 });
    expect((await status(id)).extraction_status).toBe("pending");
  });
});
