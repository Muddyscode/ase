import { WorkspaceId, instant } from "@ase/domain";
import { describe, expect, it } from "vitest";
import type { Member, MemberRole } from "../member/ports";
import {
  finishUpload,
  kindFitsType,
  listDocuments,
  reviewDocument,
  startUpload,
} from "./documents";
import type { DocumentRecord, DocumentsStore, NewDocument } from "./ports";

const WS = WorkspaceId("00000000-0000-4000-8000-000000000001");
const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const as = (role: MemberRole): Member => ({ userId: "u1", workspaceId: WS, role });
const PDF: NewDocument = {
  kind: "invoice",
  fileName: "march.pdf",
  mime: "application/pdf",
  sizeBytes: 2048,
  sha256: "a".repeat(64),
};

function world() {
  const docs: DocumentRecord[] = [];
  const inBucket = new Set<string>();
  let n = 0;
  const store: DocumentsStore = {
    inWorkspace: (_ws, fn) =>
      fn({
        create: (_user, d) => {
          n += 1;
          const doc: DocumentRecord = {
            ...d,
            id: id(n),
            path: `${WS}/${id(n)}`,
            extractionStatus: "pending",
            suggestion: null,
            confirmed: null,
            uploadedAt: null,
            reviewedAt: null,
            createdAt: instant(n),
          };
          docs.push(doc);
          return Promise.resolve(doc);
        },
        document: (docId) => Promise.resolve(docs.find((d) => d.id === docId) ?? null),
        list: (before, limit) =>
          Promise.resolve(
            [...docs]
              .reverse()
              .filter((d) => before === null || d.createdAt < before.createdAt)
              .slice(0, limit),
          ),
        fileArrived: (docId) => Promise.resolve(inBucket.has(docId)),
        markArrived: (docId) => {
          const i = docs.findIndex((d) => d.id === docId);
          const d = docs[i];
          if (d !== undefined) docs[i] = { ...d, uploadedAt: instant(99) };
          return Promise.resolve();
        },
        sameFile: (sha, except) =>
          Promise.resolve(docs.filter((d) => d.sha256 === sha && d.id !== except).length),
        review: (_user, docId, confirmed) => {
          const i = docs.findIndex((d) => d.id === docId);
          const d = docs[i];
          if (d !== undefined) docs[i] = { ...d, confirmed, reviewedAt: instant(100) };
          return Promise.resolve();
        },
      }),
  };
  const read = (docId: string, suggestion: Record<string, unknown> | null) => {
    const i = docs.findIndex((d) => d.id === docId);
    const d = docs[i];
    if (d !== undefined) docs[i] = { ...d, extractionStatus: "done", suggestion };
  };
  return { store, docs, inBucket, read };
}

describe("uploads (ADR 0018, 4.6)", () => {
  it("lets owners, approvers and payers start an upload, and warns about the same file", async () => {
    const w = world();
    for (const role of ["owner", "approver", "payer"] as const) {
      expect((await startUpload(w.store)(as(role), PDF)).kind).toBe("started");
    }
    const again = await startUpload(w.store)(as("owner"), PDF);
    expect(again).toMatchObject({ kind: "started", sameFile: 3 });
    for (const role of ["finance_viewer", "developer"] as const) {
      expect(await startUpload(w.store)(as(role), PDF)).toEqual({ kind: "forbidden" });
    }
  });

  it("keeps a payee list a CSV, and a CSV a payee list or bank statement", async () => {
    expect(kindFitsType({ kind: "payee_list", mime: "application/pdf" })).toBe(false);
    expect(kindFitsType({ kind: "invoice", mime: "text/csv" })).toBe(false);
    expect(kindFitsType({ kind: "bank_statement", mime: "text/csv" })).toBe(true);
    const w = world();
    const r = await startUpload(w.store)(as("owner"), { ...PDF, kind: "payee_list" });
    expect(r).toEqual({ kind: "wrong_type" });
  });

  it("finishes only once the file is in the bucket, and finishing twice is fine", async () => {
    const w = world();
    const started = await startUpload(w.store)(as("payer"), PDF);
    if (started.kind !== "started") throw new Error("not started");
    const docId = started.document.id;
    expect(await finishUpload(w.store)(as("payer"), docId)).toEqual({ kind: "not_arrived" });
    w.inBucket.add(docId);
    const done = await finishUpload(w.store)(as("payer"), docId);
    expect(done).toMatchObject({ kind: "finished", document: { uploadedAt: 99 } });
    w.inBucket.delete(docId);
    expect((await finishUpload(w.store)(as("payer"), docId)).kind).toBe("finished");
    expect(await finishUpload(w.store)(as("payer"), id(404))).toEqual({ kind: "not_found" });
    expect(await finishUpload(w.store)(as("payer"), "nope")).toEqual({ kind: "not_found" });
    expect(await finishUpload(w.store)(as("finance_viewer"), docId)).toEqual({
      kind: "forbidden",
    });
  });

  it("pages newest first, and hides papers from developers", async () => {
    const w = world();
    for (let i = 0; i < 3; i += 1) await startUpload(w.store)(as("owner"), PDF);
    const first = await listDocuments(w.store)(as("finance_viewer"), null, 2);
    if (first.kind !== "page") throw new Error("no page");
    expect(first.items.map((d) => d.id)).toEqual([id(3), id(2)]);
    expect(first.next).toEqual({ createdAt: 2, id: id(2) });
    const second = await listDocuments(w.store)(as("finance_viewer"), first.next, 2);
    expect(second).toMatchObject({ items: [{ id: id(1) }], next: null });
    expect(await listDocuments(w.store)(as("developer"), null, 2)).toEqual({ kind: "forbidden" });
  });

  it("confirms the suggestion, the person's version, or nothing (rule 27)", async () => {
    const w = world();
    const docs: string[] = [];
    for (let i = 0; i < 4; i += 1) {
      const s = await startUpload(w.store)(as("owner"), PDF);
      if (s.kind !== "started") throw new Error("not started");
      docs.push(s.document.id);
    }
    const [a = "", b = "", c = "", d = ""] = docs;
    const review = reviewDocument(w.store);
    const nothing = { accept: false, corrected: null };
    expect(await review(as("owner"), a, nothing)).toEqual({ kind: "not_ready" });
    for (const x of docs) {
      w.inBucket.add(x);
      await finishUpload(w.store)(as("owner"), x);
    }
    expect(await review(as("owner"), a, nothing)).toEqual({ kind: "not_ready" });
    w.read(a, { total: "100" });
    w.read(b, { total: "100" });
    w.read(c, null);
    w.read(d, { total: "5" });

    const accepted = await review(as("approver"), a, { accept: true, corrected: null });
    expect(accepted).toMatchObject({ kind: "reviewed", document: { confirmed: { total: "100" } } });
    expect(await review(as("owner"), a, nothing)).toEqual({ kind: "already_checked" });

    const changed = await review(as("payer"), b, { accept: false, corrected: { total: "90" } });
    expect(changed).toMatchObject({ document: { confirmed: { total: "90" } } });

    expect(await review(as("owner"), c, { accept: true, corrected: null })).toEqual({
      kind: "nothing_to_accept",
    });
    expect(await review(as("owner"), d, { accept: true, corrected: { total: "1" } })).toEqual({
      kind: "nothing_to_accept",
    });
    const setAside = await review(as("owner"), d, nothing);
    expect(setAside).toMatchObject({ document: { confirmed: null, reviewedAt: 100 } });
    expect(await review(as("finance_viewer"), c, nothing)).toEqual({ kind: "forbidden" });
  });
});
