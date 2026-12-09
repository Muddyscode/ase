import { instant, type Instant, type IntentId, type WorkspaceId } from "@ase/domain";
import { beforeEach, describe, expect, it } from "vitest";
import type { ExecutionDeps } from "../rails/execute";
import { runWorker } from "../rails/worker";
import { MEMORY_AGENT, memoryExecution, type MemoryExecution } from "../test-support";
import type { ReceiptKeys, ReceiptSigner } from "./ports";
import {
  getReceipt,
  sealReceipt,
  verifyAllChains,
  verifyReceiptChain,
  type SealDeps,
} from "./seal";

// A stand-in hash and signature: the application has no crypto of its own.
// The real SHA-256 and Ed25519 are tested in domain and adapters.
function fakeSha(text: string): string {
  let out = "";
  for (let seed = 1; seed <= 8; seed++) {
    let h = 0x811c9dc5 ^ seed;
    for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 0x01000193);
    out += (h >>> 0).toString(16).padStart(8, "0");
  }
  return out;
}
const signer: ReceiptSigner = { keyId: "00000000000000a1", sign: (m) => `sig(${fakeSha(m)})` };
const keys: ReceiptKeys = {
  verify: (keyId, m, s) =>
    keyId !== signer.keyId ? "unknown_key" : s === signer.sign(m) ? "ok" : "bad",
  publicKeys: () => [{ keyId: signer.keyId, algorithm: "Ed25519", publicKey: "pk" }],
};

const WS = "11111111-1111-4111-8111-111111111111" as WorkspaceId;
const A = "a0000000-0000-4000-8000-000000000001" as IntentId;
const B = "b0000000-0000-4000-8000-000000000002" as IntentId;

let t = Date.UTC(2026, 11, 9, 12);
const clock = { now: (): Instant => instant(t) };
let mem: MemoryExecution;
let seal: SealDeps;
const verify = () => ({ receipts: mem.receipts, keys, sha256Hex: fakeSha });

function approve(id: IntentId) {
  mem.approve(
    {
      id,
      workspaceId: WS,
      mandateId: "m0000000-0000-4000-8000-000000000001",
      rail: "transfer",
      amountMinor: 350000n,
      currency: "NGN",
      merchant: null,
      payeeId: null,
      task: "Pay rider",
      quote: null,
    },
    clock.now(),
  );
}

const move = (id: IntentId, path: readonly string[]) =>
  mem.store.inWorkspace(WS, async (tx) => {
    for (let i = 1; i < path.length; i++) {
      await tx.setStatus(id, path[i - 1] as never, path[i] as never);
    }
  });

beforeEach(() => {
  t = Date.UTC(2026, 11, 9, 12);
  mem = memoryExecution({ receipts: { sha256Hex: fakeSha } });
  seal = { receipts: mem.receipts, signer, clock, sha256Hex: fakeSha };
});

describe("sealReceipt", () => {
  it("seals nothing before an outcome, a receipt at one, and nothing twice", async () => {
    approve(A);
    expect(await sealReceipt(seal, WS, A)).toEqual({ kind: "none" });
    await move(A, ["approved", "funding", "failed"]);
    expect(await sealReceipt(seal, WS, A)).toEqual({ kind: "receipt", seq: 1n });
    expect(await sealReceipt(seal, WS, A)).toEqual({ kind: "none" });
    expect(mem.state.receipts).toHaveLength(1);
    const [entry] = mem.state.receipts;
    expect(entry).toMatchObject({ kind: "receipt", seq: 1n, prevHash: null, keyId: signer.keyId });
    expect(JSON.parse(entry?.canonical ?? "")).toMatchObject({
      schema: "ase.receipt/1",
      kind: "receipt",
      seq: "1",
      sealed_at: "2026-12-09T12:00:00.000Z",
      facts: { status: "failed", intent: { amount_minor: "350000", currency: "NGN" } },
    });
  });

  it("chains entries across intents and adds an addendum when the story grows", async () => {
    approve(A);
    approve(B);
    await move(A, ["approved", "funding", "sending", "settled"]);
    await move(B, ["approved", "funding", "failed"]);
    await sealReceipt(seal, WS, A);
    await sealReceipt(seal, WS, B);
    t += 60_000;
    await move(A, ["settled", "needs_attention"]);
    expect(await sealReceipt(seal, WS, A)).toEqual({ kind: "addendum", seq: 3n });
    const [r1, r2, r3] = mem.state.receipts;
    expect(r2?.prevHash).toBe(r1?.hash);
    expect(r3).toMatchObject({ kind: "addendum", receiptSeq: 1n, prevHash: r2?.hash });
    expect(JSON.parse(r3?.canonical ?? "")).toMatchObject({
      receipt_seq: "1",
      changes: ["status:needs_attention"],
    });
    expect(await verifyReceiptChain(verify(), WS)).toEqual({
      ok: true,
      entries: 3,
      head: r3?.hash,
    });
  });
});

describe("verifyReceiptChain", () => {
  beforeEach(async () => {
    approve(A);
    approve(B);
    await move(A, ["approved", "funding", "failed"]);
    await move(B, ["approved", "funding", "failed"]);
    // Seal through the jobs the status moves queued, as the worker would.
    mem.state.jobs.forEach((j) => {
      if (j.kind === "seal_receipt") j.status = "done";
    });
    await sealReceipt(seal, WS, A);
    await sealReceipt(seal, WS, B);
  });

  it("passes an honest chain", async () => {
    expect((await verifyReceiptChain(verify(), WS)).ok).toBe(true);
    expect(await verifyAllChains(verify())).toEqual([
      { workspaceId: WS, result: expect.objectContaining({ ok: true, entries: 2 }) as unknown },
    ]);
  });

  it("finds an edited amount", async () => {
    const e = mem.state.receipts[0]!;
    mem.state.receipts[0] = { ...e, canonical: e.canonical.replace("350000", "35000000") };
    expect(await verifyReceiptChain(verify(), WS)).toMatchObject({
      ok: false,
      code: "hash_mismatch",
      seq: 1n,
    });
  });

  it("finds a deleted receipt, but not one whose seal job is still queued", async () => {
    mem.state.receipts.pop();
    expect(await verifyReceiptChain(verify(), WS)).toMatchObject({
      ok: false,
      code: "missing_receipt",
      intentId: B,
    });
    mem.state.jobs.push({
      id: "job-x",
      workspaceId: WS,
      kind: "seal_receipt",
      payload: { intent_id: B },
      status: "pending",
      runAfter: 0,
      attempts: 0,
    });
    expect((await verifyReceiptChain(verify(), WS)).ok).toBe(true);
  });

  it("finds an intent whose facts changed with no seal to follow", async () => {
    mem.state.intents.find((i) => i.id === A)!.amountMinor = 1n;
    expect(await verifyReceiptChain(verify(), WS)).toMatchObject({
      ok: false,
      code: "stale_receipt",
      intentId: A,
    });
  });
});

describe("getReceipt", () => {
  it("shows an agent its own intent's entries with the keys that sealed them", async () => {
    approve(A);
    await move(A, ["approved", "funding", "failed"]);
    await sealReceipt(seal, WS, A);
    const view = await getReceipt(verify(), WS, MEMORY_AGENT, A);
    expect(view?.entries).toHaveLength(1);
    expect(view?.keys).toEqual([{ keyId: signer.keyId, algorithm: "Ed25519", publicKey: "pk" }]);
    expect(await getReceipt(verify(), WS, "another-agent", A)).toBeNull();
    expect(await getReceipt(verify(), WS, MEMORY_AGENT, B)).toBeNull();
  });
});

describe("the seal_receipt job", () => {
  const deps = (withSeal: boolean): ExecutionDeps => ({
    store: mem.store,
    health: mem.health,
    rails: { issuers: [], transfers: [], billers: [] },
    clock,
    timer: { after: () => ({ elapsed: new Promise<void>(() => undefined), cancel() {} }) },
    ...(withSeal ? { seal } : {}),
  });

  it("is queued by every outcome and sealed by the worker", async () => {
    approve(A);
    await move(A, ["approved", "funding", "failed"]);
    expect(mem.state.jobs.filter((j) => j.kind === "seal_receipt")).toHaveLength(1);
    await runWorker(deps(true), 20);
    expect(mem.state.receipts).toHaveLength(1);
    expect(mem.state.jobs.every((j) => j.kind !== "seal_receipt" || j.status === "done")).toBe(
      true,
    );
  });

  it("waits, rather than finishing, when sealing is not wired", async () => {
    approve(A);
    await move(A, ["approved", "funding", "failed"]);
    const reports = await runWorker(deps(false), 20);
    expect(reports.some((r) => r.kind === "retry" && /not wired/.test(r.error))).toBe(true);
    expect(mem.state.receipts).toHaveLength(0);
  });
});
