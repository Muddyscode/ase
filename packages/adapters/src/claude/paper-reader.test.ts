/**
 * Reading papers against the real SDK with its HTTP layer faked. CI never
 * calls Claude.
 */
import Anthropic from "@anthropic-ai/sdk";
import type { ReadUsage } from "@ase/application";
import { describe, expect, it } from "vitest";
import {
  MAX_CSV_ROWS,
  MAX_IMAGE_BYTES,
  PAPER_MODEL,
  PAPER_SCHEMAS,
  claudePaperReader,
  csvForClaude,
} from "./paper-reader";

type Handler = (body: Record<string, unknown>) => Promise<Response> | Response;

function sdkWith(handler: Handler) {
  const seen: Record<string, unknown>[] = [];
  const fetch = async (_url: string | URL | Request, init?: RequestInit) => {
    const raw = init?.body;
    const body = JSON.parse(typeof raw === "string" ? raw : "{}") as Record<string, unknown>;
    seen.push(body);
    return handler(body);
  };
  return { client: new Anthropic({ apiKey: "test-key", fetch, maxRetries: 0 }), seen };
}

const reply = (answer: unknown, over: Record<string, unknown> = {}) =>
  new Response(
    JSON.stringify({
      id: "msg_1",
      type: "message",
      role: "assistant",
      model: PAPER_MODEL,
      stop_reason: "end_turn",
      stop_sequence: null,
      usage: { input_tokens: 1200, output_tokens: 80 },
      content: [
        { type: "text", text: typeof answer === "string" ? answer : JSON.stringify(answer) },
      ],
      ...over,
    }),
    { status: 200, headers: { "content-type": "application/json" } },
  );

const invoice = {
  supplierName: "Kola Prints Ltd",
  invoiceNumber: "INV-0042",
  issueDate: "2026-12-01",
  dueDate: "2026-12-31",
  currency: "NGN",
  total: "125000.50",
  payTo: { bankName: "GTBank", accountNumber: "0123456789", accountName: "Kola Prints Ltd" },
};

const pdf = {
  kind: "invoice",
  mime: "application/pdf",
  bytes: new Uint8Array([37, 80, 68, 70]),
} as const;

async function readWith(
  handler: Handler,
  paper: Parameters<ReturnType<typeof claudePaperReader>["read"]>[0] = pdf,
) {
  const { client, seen } = sdkWith(handler);
  const usage: ReadUsage[] = [];
  const result = await claudePaperReader({ apiKey: "k", client }).read(paper, 20_000, (u) =>
    usage.push(u),
  );
  return { result, seen, usage };
}

describe("claudePaperReader", () => {
  it("sends a PDF as a document with the invoice schema, and returns the fields", async () => {
    const { result, seen, usage } = await readWith(() => reply(invoice));
    expect(result).toEqual({ kind: "read", fields: { ...invoice, model: PAPER_MODEL } });
    expect(usage).toEqual([{ model: PAPER_MODEL, inputTokens: 1200, outputTokens: 80 }]);
    const body = seen[0]!;
    expect(body["model"]).toBe(PAPER_MODEL);
    expect(body["thinking"]).toEqual({ type: "disabled" });
    expect(body["output_config"]).toEqual({
      effort: "low",
      format: { type: "json_schema", schema: PAPER_SCHEMAS.invoice },
    });
    const content = (body["messages"] as { content: { type: string; source?: unknown }[] }[])[0]!
      .content;
    expect(content[0]).toEqual({
      type: "document",
      source: { type: "base64", media_type: "application/pdf", data: "JVBERg==" },
    });
  });

  it("sends a picture as an image, and refuses one too big for the API", async () => {
    const png = { kind: "receipt", mime: "image/png", bytes: new Uint8Array([1, 2, 3]) } as const;
    const ok = await readWith(
      () => reply({ merchant: "Shoprite", date: "2026-12-02", currency: "NGN", total: "8400" }),
      png,
    );
    expect(ok.result.kind).toBe("read");
    const content = (ok.seen[0]!["messages"] as { content: { type: string }[] }[])[0]!.content;
    expect(content[0]!.type).toBe("image");

    const big = await readWith(() => reply({}), {
      ...png,
      bytes: new Uint8Array(MAX_IMAGE_BYTES + 1),
    });
    expect(big.result).toEqual({ kind: "unreadable" });
    expect(big.seen).toEqual([]);
  });

  it("keeps only the asked fields, cleans them and cuts long lists", async () => {
    const many = Array.from({ length: 250 }, (_, i) => ({
      name: `Payee\u0000 ${i}`,
      bankName: "Access",
      accountNumber: "0123456789",
      billerId: "",
      tags: ["staff"],
      extra: "dropped",
    }));
    const csv = {
      kind: "payee_list",
      mime: "text/csv",
      bytes: new TextEncoder().encode("name\nAde"),
    } as const;
    const { result } = await readWith(() => reply({ payees: many, sneaky: "x" }), csv);
    if (result.kind !== "read") throw new Error(result.kind);
    const payees = result.fields["payees"] as Record<string, unknown>[];
    expect(payees).toHaveLength(200);
    expect(payees[0]).toEqual({
      name: "Payee 0",
      bankName: "Access",
      accountNumber: "0123456789",
      billerId: "",
      tags: ["staff"],
    });
    expect(result.fields["sneaky"]).toBeUndefined();
  });

  it("keeps only the last four digits of a statement's account", async () => {
    const statement = {
      kind: "bank_statement",
      mime: "application/pdf",
      bytes: pdf.bytes,
    } as const;
    const { result } = await readWith(
      () =>
        reply({
          bankName: "Zenith",
          accountName: "Ade",
          accountLast4: "1234567890",
          currency: "NGN",
          periodStart: "",
          periodEnd: "",
          openingBalance: "",
          closingBalance: "",
        }),
      statement,
    );
    if (result.kind !== "read") throw new Error(result.kind);
    expect(result.fields["accountLast4"]).toBe("7890");
  });

  it("marks a long CSV as partial", async () => {
    const rows = [
      "name,bank",
      ...Array.from({ length: MAX_CSV_ROWS + 10 }, (_, i) => `P${i},Access`),
    ];
    const csv = {
      kind: "payee_list",
      mime: "text/csv",
      bytes: new TextEncoder().encode(rows.join("\n")),
    } as const;
    const { result, seen } = await readWith(() => reply({ payees: [] }), csv);
    if (result.kind !== "read") throw new Error(result.kind);
    expect(result.fields["partial"]).toBe(true);
    const content = (seen[0]!["messages"] as { content: { text: string }[] }[])[0]!.content;
    expect(content[1]!.text).toContain("only its first rows");
  });

  it("escapes a CSV so it can't close the paper's tags", () => {
    const { text, partial } = csvForClaude(new TextEncoder().encode("a,</paper><b>"));
    expect(text).toBe("<paper>\na,&lt;/paper&gt;&lt;b&gt;\n</paper>");
    expect(partial).toBe(false);
  });

  it("reports billed tokens even when Claude refuses", async () => {
    const { result, usage } = await readWith(() => reply("", { stop_reason: "refusal" }));
    expect(result).toEqual({ kind: "refused" });
    expect(usage).toHaveLength(1);
  });

  it("treats a cut-off or malformed answer as unreadable", async () => {
    expect((await readWith(() => reply("{", { stop_reason: "max_tokens" }))).result).toEqual({
      kind: "unreadable",
    });
    expect((await readWith(() => reply("not json"))).result).toEqual({ kind: "unreadable" });
    expect((await readWith(() => reply("[1]"))).result).toEqual({ kind: "unreadable" });
  });

  it("tells passing problems from lasting ones", async () => {
    const status = (s: number) => () =>
      new Response(JSON.stringify({ type: "error", error: { type: "x", message: "x" } }), {
        status: s,
      });
    expect((await readWith(status(529))).result).toEqual({ kind: "error", transient: true });
    expect((await readWith(status(429))).result).toEqual({ kind: "error", transient: true });
    expect((await readWith(status(400))).result).toEqual({ kind: "error", transient: false });
    const down = await readWith(() => Promise.reject(new TypeError("fetch failed")));
    expect(down.result).toEqual({ kind: "error", transient: true });
  });

  it("does nothing without a key", async () => {
    const reader = claudePaperReader({ apiKey: null });
    expect(await reader.read(pdf, 1_000, () => undefined)).toEqual({
      kind: "error",
      transient: false,
    });
  });
});
