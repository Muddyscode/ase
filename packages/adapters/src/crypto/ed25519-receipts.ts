/**
 * Receipt signatures over node:crypto (ADR 0011, 2.2): Ed25519, a private
 * key that lives only in the environment, and public keys anyone can use.
 *
 * The key is a 32-byte seed in base64 (RECEIPT_SIGNING_KEY). Node takes
 * Ed25519 keys as DER, so the seed and the raw public key are wrapped in
 * their fixed PKCS#8 and SPKI prefixes (RFC 8410).
 */
import {
  createHash,
  createPrivateKey,
  createPublicKey,
  randomBytes,
  sign,
  verify,
  type KeyObject,
} from "node:crypto";
import type { PublicKeyInfo, ReceiptKeys, ReceiptSigner } from "@ase/application";

const PKCS8_PREFIX = Buffer.from("302e020100300506032b657004220420", "hex");
const SPKI_PREFIX = Buffer.from("302a300506032b6570032100", "hex");
const BASE64 = /^[A-Za-z0-9+/]+={0,2}$/;

export class BadReceiptKeyError extends Error {}

function bytes32(base64: string, what: string): Buffer {
  const trimmed = base64.trim();
  const buf = BASE64.test(trimmed) ? Buffer.from(trimmed, "base64") : Buffer.alloc(0);
  if (buf.length !== 32) throw new BadReceiptKeyError(`${what} must be 32 bytes in base64`);
  return buf;
}

/** The first 16 hex characters of the SHA-256 of the raw public key. */
export const receiptKeyId = (rawPublicKey: Buffer): string =>
  createHash("sha256").update(rawPublicKey).digest("hex").slice(0, 16);

const publicKeyObject = (raw: Buffer): KeyObject =>
  createPublicKey({ key: Buffer.concat([SPKI_PREFIX, raw]), format: "der", type: "spki" });

export interface Ed25519Signer extends ReceiptSigner {
  readonly publicKey: PublicKeyInfo;
}

/** A signer from a base64 seed. Throws on anything that is not 32 bytes. */
export function ed25519Signer(seedBase64: string): Ed25519Signer {
  const seed = bytes32(seedBase64, "RECEIPT_SIGNING_KEY");
  const privateKey = createPrivateKey({
    key: Buffer.concat([PKCS8_PREFIX, seed]),
    format: "der",
    type: "pkcs8",
  });
  const spki = createPublicKey(privateKey).export({ format: "der", type: "spki" });
  const raw = spki.subarray(spki.length - 32);
  const keyId = receiptKeyId(raw);
  return {
    keyId,
    publicKey: { keyId, algorithm: "Ed25519", publicKey: raw.toString("base64") },
    sign: (message) => sign(null, Buffer.from(message, "utf8"), privateKey).toString("base64"),
  };
}

/** A new seed, for `pnpm --filter @ase/worker receipt-key`. */
export const newReceiptSeed = (): string => randomBytes(32).toString("base64");

/** Verification with every public key we have ever sealed with. */
export function ed25519Keys(publicKeysBase64: readonly string[]): ReceiptKeys {
  const keys = new Map<string, { info: PublicKeyInfo; key: KeyObject }>();
  for (const b64 of publicKeysBase64) {
    const raw = bytes32(b64, "a receipt public key");
    const keyId = receiptKeyId(raw);
    keys.set(keyId, {
      info: { keyId, algorithm: "Ed25519", publicKey: raw.toString("base64") },
      key: publicKeyObject(raw),
    });
  }
  return {
    verify(keyId, message, signature) {
      const k = keys.get(keyId);
      if (k === undefined) return "unknown_key";
      const sig = BASE64.test(signature) ? Buffer.from(signature, "base64") : Buffer.alloc(0);
      if (sig.length !== 64) return "bad";
      return verify(null, Buffer.from(message, "utf8"), k.key, sig) ? "ok" : "bad";
    },
    publicKeys: () => [...keys.values()].map((k) => k.info),
  };
}
