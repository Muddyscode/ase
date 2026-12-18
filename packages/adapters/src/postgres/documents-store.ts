/**
 * Uploads over Postgres (ADR 0018, 4.6; migrations 0024 and 0034). The API
 * connects as ase_app, which RLS keeps to one workspace. The 0024 and 0034
 * triggers check who uploads and who checks a paper, again, and keep a paper
 * unread until its file has arrived.
 */
import { randomUUID } from "node:crypto";
import {
  DOCUMENT_KINDS,
  DOCUMENT_TYPES,
  EXTRACTION_STATUSES,
  type DocumentKind,
  type DocumentRecord,
  type DocumentType,
  type DocumentsStore,
  type DocumentsTransaction,
  type ExtractionStatus,
  type JsonObject,
  type PaperReadOutbox,
  type PaperToRead,
} from "@ase/application";
import { WorkspaceId } from "@ase/domain";
import { claudeCostMicroUsd } from "../claude/pricing";
import { approvalsScope } from "./approvals-store";
import { at, ms, toInstant } from "./intent-store";
import type { Database, Sql } from "./sql";

const oneOf =
  <T extends string>(values: readonly T[]) =>
  (v: string): v is T =>
    (values as readonly string[]).includes(v);
const isKind = oneOf<DocumentKind>(DOCUMENT_KINDS);
const isType = oneOf<DocumentType>(DOCUMENT_TYPES);
const isStatus = oneOf<ExtractionStatus>(EXTRACTION_STATUSES);

interface DocumentRow {
  id: string;
  kind: string;
  file_name: string;
  mime: string;
  size_bytes: number;
  sha256: string;
  storage_path: string;
  extraction_status: string;
  suggestion: JsonObject | null;
  confirmed: JsonObject | null;
  uploaded_at: string | null;
  reviewed_at: string | null;
  created_at: string;
}

const documentRecord = (r: DocumentRow): DocumentRecord => {
  if (!isKind(r.kind) || !isType(r.mime) || !isStatus(r.extraction_status)) {
    throw new Error(`document ${r.id} has an unknown kind, type or status`);
  }
  return {
    id: r.id,
    kind: r.kind,
    fileName: r.file_name,
    mime: r.mime,
    sizeBytes: r.size_bytes,
    sha256: r.sha256,
    path: r.storage_path,
    extractionStatus: r.extraction_status,
    suggestion: r.suggestion,
    confirmed: r.confirmed,
    uploadedAt: r.uploaded_at === null ? null : toInstant(r.uploaded_at),
    reviewedAt: r.reviewed_at === null ? null : toInstant(r.reviewed_at),
    createdAt: toInstant(r.created_at),
  };
};

// Papers page at millisecond precision, like the cursor that pages them.
const CREATED = "date_trunc('milliseconds', d.created_at)";
const COLUMNS = `d.id, d.kind, d.file_name, d.mime, d.size_bytes, d.sha256, d.storage_path,
  d.extraction_status, d.suggestion, d.confirmed,
  case when d.uploaded_at is null then null else ${ms("d.uploaded_at")} end as uploaded_at,
  case when d.reviewed_at is null then null else ${ms("d.reviewed_at")} end as reviewed_at,
  ${ms("d.created_at")} as created_at`;

function transaction(sql: Sql, workspaceId: string): DocumentsTransaction {
  const one = async (id: string) => {
    const rows = await sql.query<DocumentRow>(
      `select ${COLUMNS} from public.documents d where d.workspace_id = $1 and d.id = $2`,
      [workspaceId, id],
    );
    return rows[0] === undefined ? null : documentRecord(rows[0]);
  };
  return {
    async create(userId, document) {
      // The id is made here so the path can be written with the row:
      // 0024 checks the path is {workspace}/{id}.
      const id = randomUUID();
      await sql.query(
        `insert into public.documents
           (id, workspace_id, kind, file_name, mime, size_bytes, sha256, storage_path, uploaded_by)
         values ($1::uuid, $2::uuid, $3, $4, $5, $6, $7, $2::text || '/' || $1::text, $8)`,
        [
          id,
          workspaceId,
          document.kind,
          document.fileName,
          document.mime,
          document.sizeBytes,
          document.sha256,
          userId,
        ],
      );
      const created = await one(id);
      if (created === null) throw new Error(`document ${id} was not stored`);
      return created;
    },

    document: one,

    async list(before, limit) {
      const rows = await sql.query<DocumentRow>(
        `select ${COLUMNS} from public.documents d
         where d.workspace_id = $1
           and ($2::bigint is null or (${CREATED}, d.id) < (${at("$2")}, $3::uuid))
         order by ${CREATED} desc, d.id desc
         limit $4`,
        [workspaceId, before === null ? null : String(before.createdAt), before?.id ?? null, limit],
      );
      return rows.map(documentRecord);
    },

    async fileArrived(id) {
      const rows = await sql.query<{ arrived: boolean }>(
        "select app.document_file_arrived($1) as arrived",
        [id],
      );
      return rows[0]?.arrived === true;
    },

    async markArrived(id) {
      // 0034 writes the database's own time, whatever is sent.
      await sql.query(
        "update public.documents set uploaded_at = now() where id = $1 and uploaded_at is null",
        [id],
      );
    },

    async sameFile(sha256, exceptId) {
      const rows = await sql.query<{ n: string }>(
        `select count(*)::text as n from public.documents
         where workspace_id = $1 and sha256 = $2 and id <> $3`,
        [workspaceId, sha256, exceptId],
      );
      return Number(rows[0]?.n ?? "0");
    },

    async review(userId, id, confirmed) {
      // 0024 checks the person may check papers here, and only once.
      await sql.query(
        `update public.documents
         set reviewed_by = $2, reviewed_at = now(), confirmed = $3::jsonb
         where id = $1`,
        [id, userId, confirmed === null ? null : JSON.stringify(confirmed)],
      );
    },
  };
}

export function postgresDocumentsStore(db: Database): DocumentsStore {
  return {
    inWorkspace(workspaceId, fn) {
      return db.transaction(async (sql) => {
        await approvalsScope(sql, workspaceId);
        return fn(transaction(sql, workspaceId));
      });
    },
  };
}

interface ToReadRow {
  id: string;
  workspace_id: string;
  kind: string;
  mime: string;
  size_bytes: number;
  sha256: string;
  storage_path: string;
  attempts: number;
}

/**
 * The worker's side of reading papers (migration 0037). Claiming and
 * finishing go through security-definer functions that serve every
 * workspace; ase_app can't set tries or leases itself.
 */
export function postgresPaperReadOutbox(db: Sql): PaperReadOutbox {
  return {
    async claim(limit, leaseMs, now) {
      const rows = await db.query<ToReadRow>(
        `select * from app.claim_paper_reads($1, $2, ${at("$3")})`,
        [limit, leaseMs, String(now)],
      );
      return rows.map((r): PaperToRead => {
        if (!isKind(r.kind) || !isType(r.mime)) {
          throw new Error(`document ${r.id} has an unknown kind or type`);
        }
        return {
          id: r.id,
          workspaceId: WorkspaceId(r.workspace_id),
          kind: r.kind,
          mime: r.mime,
          sizeBytes: Number(r.size_bytes),
          sha256: r.sha256,
          path: r.storage_path,
          attempts: Number(r.attempts),
        };
      });
    },
    async finished(id, outcome) {
      const suggestion = outcome.kind === "done" ? JSON.stringify(outcome.suggestion) : null;
      const retryAt = outcome.kind === "retry" ? String(outcome.at) : null;
      await db.query(`select app.paper_read_finished($1::uuid, $2, $3::jsonb, ${at("$4")})`, [
        id,
        outcome.kind,
        suggestion,
        retryAt,
      ]);
    },
    async readAllowed(monthStart) {
      const rows = await db.query<{ ok: boolean }>(
        `select app.document_read_allowed(${at("$1")}) as ok`,
        [String(monthStart)],
      );
      return rows[0]?.ok === true;
    },
    async recordCall(workspaceId, usage, ok) {
      await db.query(
        "select app.record_claude_call($1::uuid, $2, $3::integer, $4::integer, $5::bigint, $6, 'document_read')",
        [
          workspaceId,
          usage.model,
          usage.inputTokens,
          usage.outputTokens,
          String(claudeCostMicroUsd(usage.model, usage.inputTokens, usage.outputTokens)),
          ok,
        ],
      );
    },
  };
}
