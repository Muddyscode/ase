/**
 * Ports for uploads (ADR 0018, 4.6; migrations 0024 and 0034). The file
 * goes from the browser straight to the private documents bucket; only its
 * details reach these ports.
 */
import type { Instant, WorkspaceId } from "@ase/domain";

export const DOCUMENT_KINDS = [
  "invoice",
  "receipt",
  "payee_list",
  "bank_statement",
  "business_paper",
] as const;
export type DocumentKind = (typeof DOCUMENT_KINDS)[number];

export const DOCUMENT_TYPES = ["application/pdf", "image/png", "image/jpeg", "text/csv"] as const;
export type DocumentType = (typeof DOCUMENT_TYPES)[number];

export const EXTRACTION_STATUSES = ["pending", "done", "failed", "skipped_cap"] as const;
export type ExtractionStatus = (typeof EXTRACTION_STATUSES)[number];

export type JsonObject = Readonly<Record<string, unknown>>;

export interface NewDocument {
  readonly kind: DocumentKind;
  readonly fileName: string;
  readonly mime: DocumentType;
  readonly sizeBytes: number;
  readonly sha256: string;
}

export interface DocumentRecord extends NewDocument {
  readonly id: string;
  /** Where the file lives in the documents bucket: `{workspace}/{id}`. */
  readonly path: string;
  readonly extractionStatus: ExtractionStatus;
  /** What Claude read. Only a suggestion until a person checks it (rule 27). */
  readonly suggestion: JsonObject | null;
  /** The person's own version once checked; null if they set it aside. */
  readonly confirmed: JsonObject | null;
  readonly uploadedAt: Instant | null;
  readonly reviewedAt: Instant | null;
  readonly createdAt: Instant;
}

export interface DocumentCursor {
  readonly createdAt: Instant;
  readonly id: string;
}

export interface DocumentsTransaction {
  create(userId: string, document: NewDocument): Promise<DocumentRecord>;
  document(id: string): Promise<DocumentRecord | null>;
  /** Newest first. */
  list(before: DocumentCursor | null, limit: number): Promise<readonly DocumentRecord[]>;
  /** Is the file in the bucket at the size and type given? */
  fileArrived(id: string): Promise<boolean>;
  markArrived(id: string): Promise<void>;
  /** How many other papers here have the same SHA-256. */
  sameFile(sha256: string, exceptId: string): Promise<number>;
  review(userId: string, id: string, confirmed: JsonObject | null): Promise<void>;
}

export interface DocumentsStore {
  inWorkspace<T>(
    workspaceId: WorkspaceId,
    fn: (tx: DocumentsTransaction) => Promise<T>,
  ): Promise<T>;
}
