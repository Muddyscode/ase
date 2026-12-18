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

/* Reading papers in the worker (ADR 0016 rules 27 and 28; ADR 0018, 4.11;
 * migration 0037). */

/** A paper the worker has claimed to read. */
export interface PaperToRead {
  readonly id: string;
  readonly workspaceId: WorkspaceId;
  readonly kind: DocumentKind;
  readonly mime: DocumentType;
  readonly sizeBytes: number;
  readonly sha256: string;
  readonly path: string;
  /** This try's number, from 1 to 3. */
  readonly attempts: number;
}

export type ReadOutcome =
  | { readonly kind: "done"; readonly suggestion: JsonObject }
  | { readonly kind: "failed" }
  /** Claude reads are switched off or the month's cap is reached. */
  | { readonly kind: "skipped_cap" }
  /** Try again from this time; the third try that asks this ends as failed. */
  | { readonly kind: "retry"; readonly at: Instant };

export interface ReadUsage {
  readonly model: string;
  readonly inputTokens: number;
  readonly outputTokens: number;
}

export interface PaperReadOutbox {
  claim(limit: number, leaseMs: number, now: Instant): Promise<readonly PaperToRead[]>;
  /** No change unless the paper is still waiting to be read. */
  finished(id: string, outcome: ReadOutcome): Promise<void>;
  /** Claude checks are on and the month's Claude cap is not reached. */
  readAllowed(monthStart: Instant): Promise<boolean>;
  /** Counts toward the monthly cap, as a document read. */
  recordCall(workspaceId: WorkspaceId, usage: ReadUsage, ok: boolean): Promise<void>;
}

export type FetchedFile =
  | { readonly kind: "file"; readonly bytes: Uint8Array }
  | { readonly kind: "missing" }
  /** Bigger than the size the paper was uploaded at. */
  | { readonly kind: "too_big" }
  | { readonly kind: "error"; readonly message: string };

/** Downloads a paper from the private documents bucket. Never throws. */
export interface FileFetcher {
  fetch(path: string, maxBytes: number, deadlineMs: number): Promise<FetchedFile>;
}

export type PaperReading =
  | { readonly kind: "read"; readonly fields: JsonObject }
  /** Claude answered, but not with anything usable. */
  | { readonly kind: "unreadable" }
  | { readonly kind: "refused" }
  /** transient: a timeout, an overload or a network error worth another try. */
  | { readonly kind: "error"; readonly transient: boolean };

/** Reads one paper. Never throws; reports billed tokens through onUsage. */
export interface PaperReader {
  read(
    paper: { readonly kind: DocumentKind; readonly mime: DocumentType; readonly bytes: Uint8Array },
    deadlineMs: number,
    onUsage: (usage: ReadUsage) => void,
  ): Promise<PaperReading>;
}

/** Hex SHA-256 of the bytes. Here because this layer cannot import node:crypto. */
export interface BytesHasher {
  sha256(bytes: Uint8Array): Promise<string>;
}
