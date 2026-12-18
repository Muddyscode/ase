/**
 * Uploads (ADR 0018, 4.6; ADR 0016 rules 25 to 29). Owners, approvers and
 * payers put papers into the workspace; everyone but developers sees them.
 *
 * The browser puts the file straight into the private bucket with the
 * person's own session, under the 0024 storage policies, so the file never
 * passes through the API. Then it says the upload is done: the API checks
 * the file is there at the size and type given, and the paper waits to be
 * read (rule 28, inside the Claude cap). What was read is only a
 * suggestion until a person accepts or changes it (rule 27).
 */
import type { Member } from "../member/ports";
import type {
  DocumentCursor,
  DocumentRecord,
  DocumentsStore,
  JsonObject,
  NewDocument,
} from "./ports";

export const DOCUMENTS_PAGE_MAX = 50;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const forbidden = { kind: "forbidden" } as const;
type Forbidden = typeof forbidden;
const notFound = { kind: "not_found" } as const;
type NotFound = typeof notFound;

const uploads = (m: Member) => m.role === "owner" || m.role === "approver" || m.role === "payer";
const sees = (m: Member) => m.role !== "developer";

/** 0024: a payee list is a CSV, and a CSV is a payee list or a bank statement. */
export const kindFitsType = (d: Pick<NewDocument, "kind" | "mime">): boolean =>
  (d.kind !== "payee_list" || d.mime === "text/csv") &&
  (d.mime !== "text/csv" || d.kind === "payee_list" || d.kind === "bank_statement");

export function startUpload(store: DocumentsStore) {
  return async (
    member: Member,
    input: NewDocument,
  ): Promise<
    | Forbidden
    | { readonly kind: "wrong_type" }
    | { readonly kind: "started"; readonly document: DocumentRecord; readonly sameFile: number }
  > => {
    if (!uploads(member)) return forbidden;
    if (!kindFitsType(input)) return { kind: "wrong_type" };
    return store.inWorkspace(member.workspaceId, async (tx) => {
      const document = await tx.create(member.userId, input);
      // The same file twice is allowed; the app warns (0024).
      const sameFile = await tx.sameFile(input.sha256, document.id);
      return { kind: "started", document, sameFile } as const;
    });
  };
}

export function finishUpload(store: DocumentsStore) {
  return async (
    member: Member,
    id: string,
  ): Promise<
    | Forbidden
    | NotFound
    /** The file isn't in the bucket yet, or its size or type differ. */
    | { readonly kind: "not_arrived" }
    | { readonly kind: "finished"; readonly document: DocumentRecord }
  > => {
    if (!uploads(member)) return forbidden;
    if (!UUID.test(id)) return notFound;
    return store.inWorkspace(member.workspaceId, async (tx) => {
      const before = await tx.document(id.toLowerCase());
      if (before === null) return notFound;
      // Saying done twice changes nothing.
      if (before.uploadedAt === null) {
        if (!(await tx.fileArrived(before.id))) return { kind: "not_arrived" } as const;
        await tx.markArrived(before.id);
      }
      const document = await tx.document(before.id);
      if (document === null) throw new Error(`document ${before.id} vanished`);
      return { kind: "finished", document } as const;
    });
  };
}

export function listDocuments(store: DocumentsStore) {
  return async (
    member: Member,
    before: DocumentCursor | null,
    limit: number,
  ): Promise<
    Forbidden | { kind: "page"; items: readonly DocumentRecord[]; next: DocumentCursor | null }
  > => {
    if (!sees(member)) return forbidden;
    const size = Math.min(Math.max(Math.trunc(limit), 1), DOCUMENTS_PAGE_MAX);
    return store.inWorkspace(member.workspaceId, async (tx) => {
      const rows = await tx.list(before, size + 1);
      const items = rows.slice(0, size);
      const last = items.at(-1);
      return {
        kind: "page",
        items,
        next:
          rows.length > size && last !== undefined
            ? { createdAt: last.createdAt, id: last.id }
            : null,
      } as const;
    });
  };
}

export interface ReviewInput {
  /** Take the suggestion as it is. */
  readonly accept: boolean;
  /** The person's own version, when they change it or type it in. */
  readonly corrected: JsonObject | null;
}

export function reviewDocument(store: DocumentsStore) {
  return async (
    member: Member,
    id: string,
    input: ReviewInput,
  ): Promise<
    | Forbidden
    | NotFound
    /** Not arrived, or still being read. */
    | { readonly kind: "not_ready" }
    | { readonly kind: "already_checked" }
    /** Accepting needs a suggestion; a corrected version and accept don't mix. */
    | { readonly kind: "nothing_to_accept" }
    | { readonly kind: "reviewed"; readonly document: DocumentRecord }
  > => {
    if (!uploads(member)) return forbidden;
    if (!UUID.test(id)) return notFound;
    if (input.accept && input.corrected !== null) return { kind: "nothing_to_accept" };
    return store.inWorkspace(member.workspaceId, async (tx) => {
      const before = await tx.document(id.toLowerCase());
      if (before === null) return notFound;
      if (before.reviewedAt !== null) return { kind: "already_checked" } as const;
      if (before.uploadedAt === null || before.extractionStatus === "pending") {
        return { kind: "not_ready" } as const;
      }
      if (input.accept && before.suggestion === null) {
        return { kind: "nothing_to_accept" } as const;
      }
      // Accept: the suggestion. Change: their version. Neither: set aside.
      const confirmed = input.accept ? before.suggestion : input.corrected;
      await tx.review(member.userId, before.id, confirmed);
      const document = await tx.document(before.id);
      if (document === null) throw new Error(`document ${before.id} vanished`);
      return { kind: "reviewed", document } as const;
    });
  };
}
