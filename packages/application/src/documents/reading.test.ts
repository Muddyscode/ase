import { WorkspaceId, instant, type Instant } from "@ase/domain";
import { describe, expect, it } from "vitest";
import type { FetchedFile, PaperReading, PaperToRead, ReadOutcome, ReadUsage } from "./ports";
import {
  CARD_NUMBER_REMOVED,
  MAX_SUGGESTION_CHARS,
  PAPER_RETRY_DELAYS_MS,
  passesLuhn,
  readPapers,
  scrubCardNumbers,
  scrubText,
  type ReadPapersDeps,
} from "./reading";

const WS = WorkspaceId("00000000-0000-4000-8000-000000000001");
const NOW = instant(Date.UTC(2026, 11, 18, 10));
const BYTES = new Uint8Array([1, 2, 3, 4]);
// Stands in for SHA-256: the fake hasher returns the byte count spelled out.
const HASH = "hash-4";

const paper = (n: number, over: Partial<PaperToRead> = {}): PaperToRead => ({
  id: `p${n}`,
  workspaceId: WS,
  kind: "invoice",
  mime: "application/pdf",
  sizeBytes: 4,
  sha256: HASH,
  path: `${WS}/p${n}`,
  attempts: 1,
  ...over,
});

function world(options: {
  papers?: PaperToRead[];
  allowed?: boolean;
  file?: FetchedFile;
  reading?: PaperReading;
  usage?: ReadUsage | null;
  readerThrows?: boolean;
  finishThrows?: boolean;
}) {
  let now: Instant = NOW;
  const finished: [string, ReadOutcome][] = [];
  const recorded: [string, ReadUsage, boolean][] = [];
  const claims: [number, number, Instant][] = [];
  const monthAsked: Instant[] = [];
  let readCalls = 0;
  const deps: ReadPapersDeps = {
    clock: { now: () => now },
    outbox: {
      claim: (limit, lease, at) => {
        claims.push([limit, lease, at]);
        return Promise.resolve((options.papers ?? [paper(1)]).slice(0, limit));
      },
      finished: (id, outcome) => {
        if (options.finishThrows === true) return Promise.reject(new Error("db down"));
        finished.push([id, outcome]);
        return Promise.resolve();
      },
      readAllowed: (month) => {
        monthAsked.push(month);
        return Promise.resolve(options.allowed ?? true);
      },
      recordCall: (ws, usage, ok) => {
        recorded.push([ws, usage, ok]);
        return Promise.resolve();
      },
    },
    files: { fetch: () => Promise.resolve(options.file ?? { kind: "file", bytes: BYTES }) },
    hasher: { sha256: (b) => Promise.resolve(`hash-${b.byteLength}`) },
    reader: {
      read: (_paper, _deadline, onUsage) => {
        readCalls += 1;
        if (options.readerThrows === true) return Promise.reject(new Error("boom"));
        const usage =
          options.usage === undefined
            ? { model: "m", inputTokens: 10, outputTokens: 5 }
            : options.usage;
        if (usage !== null) onUsage(usage);
        now = instant(now + 2_000);
        return Promise.resolve(
          options.reading ?? { kind: "read", fields: { supplierName: "Kola Prints" } },
        );
      },
    },
  };
  return { deps, finished, recorded, claims, monthAsked, reads: () => readCalls };
}

describe("readPapers", () => {
  it("does nothing when no paper is waiting", async () => {
    const w = world({ papers: [] });
    expect(await readPapers(w.deps, 20_000)).toEqual({
      read: 0,
      failed: 0,
      skipped: 0,
      retrying: 0,
    });
    expect(w.monthAsked).toEqual([]);
  });

  it("reads a paper, stores the suggestion and counts the call", async () => {
    const w = world({});
    expect(await readPapers(w.deps, 20_000)).toMatchObject({ read: 1 });
    expect(w.finished).toEqual([
      ["p1", { kind: "done", suggestion: { supplierName: "Kola Prints" } }],
    ]);
    expect(w.recorded).toEqual([[WS, { model: "m", inputTokens: 10, outputTokens: 5 }, true]]);
    expect(w.claims[0]).toEqual([2, 120_000, NOW]);
    expect(w.monthAsked).toEqual([instant(Date.UTC(2026, 11, 1))]);
  });

  it("skips every claimed paper when reads are off or the cap is reached", async () => {
    const w = world({ papers: [paper(1), paper(2)], allowed: false });
    expect(await readPapers(w.deps, 20_000)).toMatchObject({ skipped: 2 });
    expect(w.reads()).toBe(0);
    expect(w.finished.map(([, o]) => o.kind)).toEqual(["skipped_cap", "skipped_cap"]);
  });

  it("fails a file that is not the one uploaded", async () => {
    const shorter = world({ file: { kind: "file", bytes: new Uint8Array([1, 2, 3]) } });
    await readPapers(shorter.deps, 20_000);
    expect(shorter.finished[0]![1]).toEqual({ kind: "failed" });

    const other = world({ papers: [paper(1, { sha256: "something-else" })] });
    await readPapers(other.deps, 20_000);
    expect(other.finished[0]![1]).toEqual({ kind: "failed" });
    expect(other.reads()).toBe(0);

    const big = world({ file: { kind: "too_big" } });
    await readPapers(big.deps, 20_000);
    expect(big.finished[0]![1]).toEqual({ kind: "failed" });
  });

  it("tries again later when storage or Claude has a passing problem", async () => {
    for (const option of [
      { file: { kind: "error", message: "502" } as FetchedFile },
      { file: { kind: "missing" } as FetchedFile },
      { reading: { kind: "error", transient: true } as PaperReading },
      { readerThrows: true },
    ]) {
      const w = world(option);
      expect(await readPapers(w.deps, 20_000)).toMatchObject({ retrying: 1 });
      const outcome = w.finished[0]![1];
      expect(outcome.kind).toBe("retry");
    }
  });

  it("waits longer before the third try", async () => {
    const first = world({ file: { kind: "error", message: "x" } });
    await readPapers(first.deps, 20_000);
    expect(first.finished[0]![1]).toEqual({ kind: "retry", at: NOW + PAPER_RETRY_DELAYS_MS[0] });
    const second = world({
      papers: [paper(1, { attempts: 2 })],
      file: { kind: "error", message: "x" },
    });
    await readPapers(second.deps, 20_000);
    expect(second.finished[0]![1]).toEqual({ kind: "retry", at: NOW + PAPER_RETRY_DELAYS_MS[1] });
  });

  it("fails a paper Claude refused, could not read or rejected", async () => {
    for (const reading of [
      { kind: "refused" },
      { kind: "unreadable" },
      { kind: "error", transient: false },
    ] as PaperReading[]) {
      const w = world({ reading });
      expect(await readPapers(w.deps, 20_000)).toMatchObject({ failed: 1 });
    }
  });

  it("takes card numbers out before the suggestion is stored", async () => {
    const w = world({
      reading: {
        kind: "read",
        fields: { note: "Paid with 4111 1111 1111 1111", account: "0123456789" },
      },
    });
    await readPapers(w.deps, 20_000);
    expect(w.finished[0]![1]).toEqual({
      kind: "done",
      suggestion: { note: `Paid with ${CARD_NUMBER_REMOVED}`, account: "0123456789" },
    });
  });

  it("fails a suggestion too big to keep", async () => {
    const w = world({
      reading: { kind: "read", fields: { text: "x".repeat(MAX_SUGGESTION_CHARS) } },
    });
    expect(await readPapers(w.deps, 20_000)).toMatchObject({ failed: 1 });
  });

  it("puts a paper back when its time is nearly gone before Claude is asked", async () => {
    const w = world({});
    expect(await readPapers(w.deps, 500)).toMatchObject({ retrying: 1 });
    expect(w.reads()).toBe(0);
  });

  it("leaves the paper to its lease when the result cannot be written", async () => {
    const w = world({ finishThrows: true });
    expect(await readPapers(w.deps, 20_000)).toMatchObject({ retrying: 1, read: 0 });
  });
});

describe("card numbers", () => {
  it("knows the Luhn check", () => {
    expect(passesLuhn("4111111111111111")).toBe(true);
    expect(passesLuhn("4111111111111112")).toBe(false);
  });

  it("removes card-shaped numbers in any common layout", () => {
    expect(scrubText("4111-1111-1111-1111")).toBe(CARD_NUMBER_REMOVED);
    expect(scrubText("card 5500005555555559 used")).toBe(`card ${CARD_NUMBER_REMOVED} used`);
    expect(scrubText("378282246310005")).toBe(CARD_NUMBER_REMOVED);
  });

  it("leaves account numbers, amounts, dates and non-card digits alone", () => {
    for (const text of [
      "0123456789",
      "N1,250,000.00",
      "2026-12-18",
      "4111111111111112",
      "INV-2026-0042",
    ]) {
      expect(scrubText(text)).toBe(text);
    }
  });

  it("looks inside lists, nested fields and long whole numbers", () => {
    expect(
      scrubCardNumbers({
        payees: [{ name: "Ade", ref: "4111111111111111" }],
        raw: 4111111111111111,
        total: 125000,
      }),
    ).toEqual({
      payees: [{ name: "Ade", ref: CARD_NUMBER_REMOVED }],
      raw: CARD_NUMBER_REMOVED,
      total: 125000,
    });
  });
});
