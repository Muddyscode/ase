/**
 * Checks a receipt at the agent's edge (ADR 0012, 2.1): each entry's hash is
 * recomputed from its exact canonical text (ADR 0011, 2.3) and its Ed25519
 * signature checked with the public key, whose id must match the key itself.
 */
import { createHash, createPublicKey, verify } from "node:crypto";
import { receiptHashInput } from "@ase/domain";

/** DER prefix of an Ed25519 public key in SubjectPublicKeyInfo form. */
const SPKI_PREFIX = Buffer.from("302a300506032b6570032100", "hex");

export interface WireEntry {
  readonly seq: string;
  readonly kind: string;
  readonly canonical: string;
  readonly hash: string;
  readonly prevHash: string | null;
  readonly signature: string;
  readonly keyId: string;
}

export interface WireKey {
  readonly keyId: string;
  readonly algorithm: string;
  readonly publicKey: string;
}

export type EntryCheck =
  | { readonly seq: string; readonly ok: true }
  | { readonly seq: string; readonly ok: false; readonly problem: string };

const sha256 = (text: string): string => createHash("sha256").update(text, "utf8").digest("hex");

export function checkEntry(entry: WireEntry, keys: readonly WireKey[]): EntryCheck {
  const fail = (problem: string): EntryCheck => ({ seq: entry.seq, ok: false, problem });
  let body: { workspace_id?: unknown; seq?: unknown };
  try {
    body = JSON.parse(entry.canonical) as typeof body;
  } catch {
    return fail("its canonical text is not JSON");
  }
  if (typeof body.workspace_id !== "string" || body.seq !== entry.seq || !/^\d+$/.test(entry.seq)) {
    return fail("its sequence number does not match its contents");
  }
  const want = sha256(
    receiptHashInput({
      workspaceId: body.workspace_id,
      seq: BigInt(entry.seq),
      prevHash: entry.prevHash,
      canonical: entry.canonical,
    }),
  );
  if (want !== entry.hash) return fail("its hash does not match its contents");

  const key = keys.find((k) => k.keyId === entry.keyId && k.algorithm === "Ed25519");
  if (key === undefined) return fail(`no public key with id ${entry.keyId}`);
  const raw = Buffer.from(key.publicKey, "base64");
  if (raw.length !== 32) return fail("the public key is not 32 bytes");
  if (createHash("sha256").update(raw).digest("hex").slice(0, 16) !== key.keyId) {
    return fail("the key id does not belong to the public key");
  }
  const publicKey = createPublicKey({
    key: Buffer.concat([SPKI_PREFIX, raw]),
    format: "der",
    type: "spki",
  });
  const ok = verify(
    null,
    Buffer.from(entry.hash, "ascii"),
    publicKey,
    Buffer.from(entry.signature, "base64"),
  );
  return ok ? { seq: entry.seq, ok: true } : fail("the signature does not verify");
}
