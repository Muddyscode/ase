/**
 * Reading papers with Gemini, with Google's HTTP answers faked. The same cases
 * as Claude's tests. CI never calls Google.
 */
import type { PaperReader, ReadUsage } from "@ase/application";
import { describe, expect, it } from "vitest";
import { MAX_CSV_ROWS, PAPER_SCHEMAS, PAPER_SYSTEM } from "../questions/paper";
import { GEMINI_MODEL } from "./generate";
import { geminiPaperReader } from "./paper-reader";
import { geminiReply, googleWith, json, type SeenRequest } from "./test-support";

const invoice = {
  supplierName: "Kola Prints Ltd",
  invoiceNumber: "INV-0042",
  issueDate: "2026-12-01",
  dueDate: "2026-12-31",
  currency: "NGN",
  total: "125000.50",
  payTo: { bankName: "GTBank", accountNumber: "0123456789", accountName: "Kola Prints Ltd" },
};
const receipt = { merchant: "Shoprite", date: "2026-12-02", currency: "NGN", total: "8400" };

type Paper = Parameters<PaperReader["read"]>[0];
const pdf: Paper = {
  kind: "invoice",
  mime: "application/pdf",
  bytes: new Uint8Array([37, 80, 68, 70]),
};
const csv = (text: string): Paper => ({
  kind: "payee_list",
  mime: "text/csv",
  bytes: new TextEncoder().encode(text),
});

async function readWith(
  handler: Parameters<typeof googleWith>[0],
  paper: Paper = pdf,
  deadline = 20_000,
) {
  const { fetch, seen } = googleWith(handler);
  const usage: ReadUsage[] = [];
  const reader = geminiPaperReader({ apiKey: "k", fetch });
  const result = await reader.read(paper, deadline, (u) => usage.push(u));
  return { result, seen, usage };
}
const partsOf = (seen: readonly SeenRequest[]) =>
  (seen[0]!.body["contents"] as { parts: Record<string, unknown>[] }[])[0]!.parts;

describe("geminiPaperReader", () => {
  it("sends a PDF with the invoice schema, and returns the fields", async () => {
    const { result, seen, usage } = await readWith(() => geminiReply(invoice));
    expect(result).toEqual({ kind: "read", fields: { ...invoice, model: GEMINI_MODEL } });
    expect(usage).toEqual([{ model: GEMINI_MODEL, inputTokens: 412, outputTokens: 31 }]);
    const body = seen[0]!.body;
    expect(body["systemInstruction"]).toEqual({ parts: [{ text: PAPER_SYSTEM }] });
    expect(body["generationConfig"]).toMatchObject({
      responseMimeType: "application/json",
      responseJsonSchema: PAPER_SCHEMAS.invoice,
    });
    expect(partsOf(seen)[0]).toEqual({
      inlineData: { mimeType: "application/pdf", data: "JVBERg==" },
    });
  });

  it.each(["image/png", "image/jpeg"] as const)("sends a %s as a picture", async (mime) => {
    const { result, seen } = await readWith(() => geminiReply(receipt), {
      kind: "receipt",
      mime,
      bytes: new Uint8Array([1, 2, 3]),
    });
    expect(result.kind).toBe("read");
    expect(partsOf(seen)[0]).toEqual({ inlineData: { mimeType: mime, data: "AQID" } });
  });

  it("the biggest upload allowed fits in Google's 20 MB request", async () => {
    const { seen } = await readWith(() => geminiReply(receipt), {
      kind: "receipt",
      mime: "image/png",
      bytes: new Uint8Array(10 * 1024 * 1024),
    });
    expect(JSON.stringify(seen[0]!.body).length).toBeLessThan(20_000_000);
  });

  it("keeps only the asked fields, cleans them and cuts long lists", async () => {
    const payee = {
      bankName: "Access",
      accountNumber: "0123456789",
      billerId: "",
      tags: ["staff"],
    };
    const payees = Array.from({ length: 250 }, (_, i) => ({
      ...payee,
      name: `Payee\u0000 ${i}`,
      extra: "dropped",
    }));
    const { result } = await readWith(() => geminiReply({ payees, sneaky: "x" }), csv("name\nAde"));
    if (result.kind !== "read") throw new Error(result.kind);
    const kept = result.fields["payees"] as Record<string, unknown>[];
    expect(kept).toHaveLength(200);
    expect(kept[0]).toEqual({ ...payee, name: "Payee 0" });
    expect(result.fields["sneaky"]).toBeUndefined();
  });

  it("keeps only the last four digits of a statement's account", async () => {
    const { result } = await readWith(() => geminiReply({ accountLast4: "1234567890" }), {
      ...pdf,
      kind: "bank_statement",
    });
    if (result.kind !== "read") throw new Error(result.kind);
    expect(result.fields["accountLast4"]).toBe("7890");
  });

  it("sends a CSV as escaped text, and marks a long one as partial", async () => {
    const rows = Array.from({ length: MAX_CSV_ROWS + 10 }, (_, i) => `P${i},</paper>`);
    const { result, seen } = await readWith(
      () => geminiReply({ payees: [] }),
      csv(["name,bank", ...rows].join("\n")),
    );
    if (result.kind !== "read") throw new Error(result.kind);
    expect(result.fields["partial"]).toBe(true);
    const parts = partsOf(seen) as { text: string }[];
    expect(parts[0]!.text.match(/<\/paper>/g)).toHaveLength(1);
    expect(parts[1]!.text).toContain("only its first rows");
  });

  it("reports the tokens even when Gemini refuses", async () => {
    const { result, usage } = await readWith(() => geminiReply("", { finishReason: "SAFETY" }));
    expect(result).toEqual({ kind: "refused" });
    expect(usage).toHaveLength(1);
  });

  it("treats a cut-off or malformed answer as unreadable", async () => {
    const unreadable = { kind: "unreadable" };
    const cut = await readWith(() => geminiReply("{", { finishReason: "MAX_TOKENS" }));
    expect(cut.result).toEqual(unreadable);
    expect((await readWith(() => geminiReply("not json"))).result).toEqual(unreadable);
    expect((await readWith(() => geminiReply("[1]"))).result).toEqual(unreadable);
    expect((await readWith(() => json({}))).result).toEqual(unreadable);
  });

  it("tells passing problems from lasting ones", async () => {
    const status = (s: number) => () => json({ error: { message: "x" } }, s);
    for (const s of [429, 500, 503]) {
      expect((await readWith(status(s))).result).toEqual({ kind: "error", transient: true });
    }
    for (const s of [400, 403]) {
      expect((await readWith(status(s))).result).toEqual({ kind: "error", transient: false });
    }
    const down = await readWith(() => Promise.reject(new TypeError("fetch failed")));
    expect(down.result).toEqual({ kind: "error", transient: true });
  });

  it("tries again later when Gemini is too slow", async () => {
    const { result } = await readWith(
      (init) =>
        new Promise((_resolve, reject) => {
          init.signal?.addEventListener("abort", () =>
            reject(new DOMException("timed out", "TimeoutError")),
          );
        }),
      pdf,
      1,
    );
    expect(result).toEqual({ kind: "error", transient: true });
  });

  it("does nothing without a key", async () => {
    const { fetch, seen } = googleWith(() => geminiReply(invoice));
    const reader = geminiPaperReader({ apiKey: null, fetch });
    expect(await reader.read(pdf, 1_000, () => undefined)).toEqual({
      kind: "error",
      transient: false,
    });
    expect(seen).toEqual([]);
  });
});
