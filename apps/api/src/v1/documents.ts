/**
 * Uploads (ADR 0018, 4.6; ADR 0016 rules 25 to 29; unit 27).
 *
 * POST /documents records the paper and answers where the browser puts the
 * file: the private documents bucket, with the person's own Supabase
 * session. The file never passes through the API. POST /documents/{id}/done
 * checks the file is there at the size and type given; only then is it
 * read. What was read stays a suggestion until a person accepts it,
 * changes it, or sets it aside (rule 27). Agent keys get 403 on all of it.
 */
import type { DocumentRecord } from "@ase/application";
import { v1 } from "@ase/contracts";
import { instant } from "@ase/domain";
import { Hono, type MiddlewareHandler } from "hono";
import { bearsAgentKey, memberAuth, type MemberEnv } from "../auth.js";
import type { ApiDeps } from "../deps.js";
import { fail } from "../http.js";
import { readBody } from "./body.js";

const CURSOR = /^(\d{1,15})_([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/i;
const UPLOADERS = "Only owners, approvers and payers put papers in or check them.";
const NOT_FOUND = "No such paper in this workspace.";

const iso = (ms: number | null) => (ms === null ? null : new Date(ms).toISOString());

export const documentWire = (d: DocumentRecord): v1.DocumentItem => ({
  id: d.id,
  kind: d.kind,
  fileName: d.fileName,
  mime: d.mime,
  sizeBytes: d.sizeBytes,
  uploadedAt: iso(d.uploadedAt),
  extractionStatus: d.extractionStatus,
  suggestion: d.suggestion === null ? null : { ...d.suggestion },
  confirmed: d.confirmed === null ? null : { ...d.confirmed },
  reviewedAt: iso(d.reviewedAt),
  createdAt: new Date(d.createdAt).toISOString(),
});

/** Supabase Storage's upload address for one object. Path parts are uuids. */
const uploadUrl = (storageUrl: string, path: string) =>
  `${storageUrl}/storage/v1/object/${v1.DOCUMENTS_BUCKET}/${path}`;

export function documentsRoutes(deps: ApiDeps): Hono<MemberEnv> {
  const app = new Hono<MemberEnv>();

  // Mounted at /v1 beside other routers, so only these paths.
  const people: MiddlewareHandler<MemberEnv> = async (c, next) => {
    c.header("Cache-Control", "no-store");
    if (bearsAgentKey(c.req.header("authorization"))) {
      return fail(c, 403, "forbidden", "Papers are put in by people. An agent key can't.");
    }
    return memberAuth(deps)(c, next);
  };
  for (const path of ["/documents", "/documents/*"]) app.use(path, people);

  app.post("/documents", async (c) => {
    const body = await readBody(c, v1.createDocumentRequest);
    if (!body.ok) return body.response;
    const b = body.value;
    const out = await deps.documents.start(c.get("member"), { ...b, fileName: b.fileName.trim() });
    switch (out.kind) {
      case "forbidden":
        return fail(c, 403, "forbidden", UPLOADERS);
      case "wrong_type":
        return fail(
          c,
          400,
          "validation_failed",
          "A payee list is a CSV, and a CSV is a payee list or a bank statement.",
          { field: "mime" },
        );
      case "started":
        return c.json<v1.CreateDocumentResponse>(
          {
            id: out.document.id,
            bucket: v1.DOCUMENTS_BUCKET,
            path: out.document.path,
            uploadUrl: uploadUrl(deps.documents.storageUrl, out.document.path),
            sameFile: out.sameFile,
          },
          201,
        );
    }
  });

  app.post("/documents/:id/done", async (c) => {
    const out = await deps.documents.finish(c.get("member"), c.req.param("id"));
    switch (out.kind) {
      case "forbidden":
        return fail(c, 403, "forbidden", UPLOADERS);
      case "not_found":
        return fail(c, 404, "not_found", NOT_FOUND);
      case "not_arrived":
        return fail(
          c,
          409,
          "conflict",
          "The file isn't in place yet, or its size or type differ from what you said.",
        );
      case "finished":
        return c.json<v1.DocumentItem>(documentWire(out.document));
    }
  });

  app.get("/documents", async (c) => {
    const q = v1.pageQuery.safeParse(c.req.query());
    const cursor = q.success && q.data.before !== undefined ? CURSOR.exec(q.data.before) : null;
    if (!q.success || (q.data.before !== undefined && cursor === null)) {
      return fail(c, 400, "validation_failed", "Use before (a cursor) and limit 1 to 50.");
    }
    const out = await deps.documents.list(
      c.get("member"),
      cursor === null
        ? null
        : { createdAt: instant(Number(cursor[1])), id: (cursor[2] as string).toLowerCase() },
      q.data.limit,
    );
    if (out.kind === "forbidden") {
      return fail(c, 403, "forbidden", "Developers work with keys, not the workspace's papers.");
    }
    return c.json<v1.DocumentsResponse>({
      items: out.items.map(documentWire),
      next: out.next === null ? null : `${out.next.createdAt}_${out.next.id}`,
    });
  });

  app.post("/documents/:id/review", async (c) => {
    const body = await readBody(c, v1.reviewDocumentRequest);
    if (!body.ok) return body.response;
    const out = await deps.documents.review(c.get("member"), c.req.param("id"), {
      accept: body.value.accept,
      corrected: body.value.corrected ?? null,
    });
    switch (out.kind) {
      case "forbidden":
        return fail(c, 403, "forbidden", UPLOADERS);
      case "not_found":
        return fail(c, 404, "not_found", NOT_FOUND);
      case "not_ready":
        return fail(c, 409, "conflict", "This paper hasn't arrived or is still being read.");
      case "already_checked":
        return fail(c, 409, "conflict", "This paper was already checked.");
      case "nothing_to_accept":
        return fail(c, 409, "conflict", "There's no reading to accept. Send your own version.");
      case "reviewed":
        return c.json<v1.DocumentItem>(documentWire(out.document));
    }
  });

  return app;
}
