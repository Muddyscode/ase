/**
 * Receipt ports (ADR 0011). The store reads the facts and appends entries;
 * the signer holds the private key, which never reaches the database.
 */
import type { IntentId, ReceiptFacts, SealedEntry, WorkspaceId } from "@ase/domain";

/** Everything sealing reads and writes in one workspace transaction. */
export interface ReceiptTransaction {
  /** Serialise appends to this workspace's chain until commit (app.lock_receipt_chain). */
  lockChain(): Promise<void>;
  /** What a receipt for this intent would say now; null if there is no such intent. */
  facts(intentId: IntentId): Promise<ReceiptFacts | null>;
  /** This intent's entries, in chain order. */
  entriesFor(intentId: IntentId): Promise<readonly SealedEntry[]>;
  /** The latest entry in this workspace's chain, or null for an empty chain. */
  head(): Promise<{ readonly seq: bigint; readonly hash: string } | null>;
  /** Append one entry. The database refuses a broken link. */
  append(entry: SealedEntry): Promise<void>;
}

/** What the verifier reads, in one consistent snapshot. */
export interface ChainSnapshot {
  readonly entries: readonly SealedEntry[];
  /**
   * The facts of every intent that has an entry or has reached an outcome,
   * except those with a seal job still to run.
   */
  readonly current: ReadonlyMap<string, ReceiptFacts>;
}

export interface ReceiptStore {
  inWorkspace<T>(workspaceId: WorkspaceId, fn: (tx: ReceiptTransaction) => Promise<T>): Promise<T>;
  snapshot(workspaceId: WorkspaceId): Promise<ChainSnapshot>;
  /** Every workspace to verify (app.receipt_workspaces). */
  workspaces(): Promise<readonly WorkspaceId[]>;
  /** One intent's entries, for reading a receipt; null if the intent is not in this workspace. */
  receiptOf(
    workspaceId: WorkspaceId,
    intentId: IntentId,
  ): Promise<{ readonly agentId: string; readonly entries: readonly SealedEntry[] } | null>;
}

export interface ReceiptSigner {
  /** The first 16 hex characters of the SHA-256 of the public key. */
  readonly keyId: string;
  /** Ed25519 over the UTF-8 bytes of `message`, base64. */
  sign(message: string): string;
}

export interface PublicKeyInfo {
  readonly keyId: string;
  readonly algorithm: "Ed25519";
  /** The raw 32-byte public key, base64. */
  readonly publicKey: string;
}

export interface ReceiptKeys {
  verify(keyId: string, message: string, signature: string): "ok" | "bad" | "unknown_key";
  publicKeys(): readonly PublicKeyInfo[];
}
