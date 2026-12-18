/**
 * Sealing and verifying receipts (ADR 0011, 2.5 and 2.7).
 */
import {
  entryCanonical,
  planEntry,
  receiptHashInput,
  verifyChain,
  verifyIntentEntries,
  type ChainResult,
  type IntentId,
  type SealedEntry,
  type WorkspaceId,
} from "@ase/domain";
import type { Clock } from "../ports";
import type { PublicKeyInfo, ReceiptKeys, ReceiptSigner, ReceiptStore } from "./ports";

export interface SealDeps {
  readonly receipts: ReceiptStore;
  readonly signer: ReceiptSigner;
  readonly clock: Clock;
  readonly sha256Hex: (text: string) => string;
}

export interface VerifyDeps {
  readonly receipts: ReceiptStore;
  readonly keys: ReceiptKeys;
  readonly sha256Hex: (text: string) => string;
}

export type SealResult =
  { readonly kind: "none" } | { readonly kind: "receipt" | "addendum"; readonly seq: bigint };

/**
 * The seal_receipt job: seal whatever has changed for this intent since its
 * last entry. Safe to run any number of times; the chain lock makes two
 * runs at once take turns, and the second finds nothing to do.
 */
export async function sealReceipt(
  deps: SealDeps,
  workspaceId: WorkspaceId,
  intentId: IntentId,
): Promise<SealResult> {
  return deps.receipts.inWorkspace(workspaceId, async (tx) => {
    await tx.lockChain();
    const facts = await tx.facts(intentId);
    if (facts === null) return { kind: "none" };
    const prior = await tx.entriesFor(intentId);
    const plan = planEntry(facts, prior);
    if (plan.kind === "none") return plan;
    const head = await tx.head();
    const seq = (head?.seq ?? 0n) + 1n;
    const prevHash = head?.hash ?? null;
    const receiptSeq = plan.kind === "addendum" ? plan.receiptSeq : null;
    const canonical = entryCanonical(
      {
        workspaceId,
        seq,
        kind: plan.kind,
        intentId,
        receiptSeq,
        sealedAt: new Date(deps.clock.now()).toISOString(),
        changes: plan.kind === "addendum" ? plan.changes : [],
      },
      facts,
    );
    const hash = deps.sha256Hex(receiptHashInput({ workspaceId, seq, prevHash, canonical }));
    const entry: SealedEntry = {
      workspaceId,
      seq,
      kind: plan.kind,
      intentId,
      receiptSeq,
      canonical,
      hash,
      prevHash,
      signature: deps.signer.sign(hash),
      keyId: deps.signer.keyId,
    };
    await tx.append(entry);
    return { kind: plan.kind, seq };
  });
}

/** Check one workspace's chain from its rows, signatures included. */
export async function verifyReceiptChain(
  deps: VerifyDeps,
  workspaceId: WorkspaceId,
): Promise<ChainResult> {
  const { entries, current } = await deps.receipts.snapshot(workspaceId);
  return verifyChain(
    workspaceId,
    entries,
    {
      sha256Hex: deps.sha256Hex,
      verifySignature: (keyId, message, signature) => deps.keys.verify(keyId, message, signature),
    },
    current,
  );
}

/**
 * GET /v1/receipts/{intentId}/verify: one payment's entries, checked on
 * their own (hash, signature, body, receipt then addenda). Not found when
 * the intent isn't in this workspace. The links between intents are the
 * whole-chain check's job (verifyReceiptChain).
 */
export async function verifyIntentReceipt(
  deps: VerifyDeps,
  workspaceId: WorkspaceId,
  intentId: IntentId,
): Promise<
  { readonly kind: "not_found" } | { readonly kind: "checked"; readonly result: ChainResult }
> {
  const found = await deps.receipts.receiptOf(workspaceId, intentId);
  if (found === null) return { kind: "not_found" };
  return {
    kind: "checked",
    result: verifyIntentEntries(workspaceId, intentId, found.entries, {
      sha256Hex: deps.sha256Hex,
      verifySignature: (keyId, message, signature) => deps.keys.verify(keyId, message, signature),
    }),
  };
}

export interface WorkspaceVerdict {
  readonly workspaceId: WorkspaceId;
  readonly result: ChainResult;
}

/** Check every workspace's chain. */
export async function verifyAllChains(deps: VerifyDeps): Promise<readonly WorkspaceVerdict[]> {
  const out: WorkspaceVerdict[] = [];
  for (const workspaceId of await deps.receipts.workspaces()) {
    out.push({ workspaceId, result: await verifyReceiptChain(deps, workspaceId) });
  }
  return out;
}

export interface ReceiptView {
  readonly intentId: IntentId;
  readonly entries: readonly SealedEntry[];
  readonly keys: readonly PublicKeyInfo[];
}

/**
 * GET /v1/receipts/:intentId: an agent reads the receipt of its own intent
 * only. Null when there is none to show it, so it cannot learn whether
 * another agent's intent exists.
 */
export async function getReceipt(
  deps: Pick<VerifyDeps, "receipts" | "keys">,
  workspaceId: WorkspaceId,
  agentId: string,
  intentId: IntentId,
): Promise<ReceiptView | null> {
  const found = await deps.receipts.receiptOf(workspaceId, intentId);
  if (found === null || found.agentId !== agentId) return null;
  return viewOf(deps, intentId, found.entries);
}

/**
 * A member's view (ADR 0013): any receipt in their own workspace. The
 * workspace comes from the member's row, never the request, and the read
 * runs under that workspace's RLS.
 */
export async function getMemberReceipt(
  deps: Pick<VerifyDeps, "receipts" | "keys">,
  workspaceId: WorkspaceId,
  intentId: IntentId,
): Promise<ReceiptView | null> {
  const found = await deps.receipts.receiptOf(workspaceId, intentId);
  return found === null ? null : viewOf(deps, intentId, found.entries);
}

function viewOf(
  deps: Pick<VerifyDeps, "keys">,
  intentId: IntentId,
  entries: ReceiptView["entries"],
): ReceiptView {
  const used = new Set(entries.map((e) => e.keyId));
  return {
    intentId,
    entries,
    keys: deps.keys.publicKeys().filter((k) => used.has(k.keyId)),
  };
}
