import { describe, expect, it } from "vitest";
import {
  BadReceiptKeyError,
  ed25519Keys,
  ed25519Signer,
  newReceiptSeed,
  receiptKeyId,
} from "./ed25519-receipts";

// RFC 8032, section 7.1, test 1: a published seed, public key and signature.
const RFC_SEED = Buffer.from(
  "9d61b19deffd5a60ba844af492ec2cc44449c5697b326919703bac031cae7f60",
  "hex",
).toString("base64");
const RFC_PUBLIC = "d75a980182b10ab7d54bfed3c964073a0ee172f3daa62325af021a68f707511a";
const RFC_EMPTY_SIG =
  "e5564300c360ac729086e2cc806e828a84877f1eb8e5d974d873e065224901555fb8821590a33bacc61e39701cf9b46bd25bf5f0595bbe24655141438e7a100b";

describe("ed25519Signer", () => {
  it("matches RFC 8032's first test vector", () => {
    const s = ed25519Signer(RFC_SEED);
    expect(Buffer.from(s.publicKey.publicKey, "base64").toString("hex")).toBe(RFC_PUBLIC);
    expect(Buffer.from(s.sign(""), "base64").toString("hex")).toBe(RFC_EMPTY_SIG);
    expect(s.keyId).toBe(receiptKeyId(Buffer.from(RFC_PUBLIC, "hex")));
    expect(s.keyId).toMatch(/^[0-9a-f]{16}$/);
  });

  it("signs in the shape the database accepts: 64 bytes, base64", () => {
    const sig = ed25519Signer(newReceiptSeed()).sign("a".repeat(64));
    expect(sig).toMatch(/^[A-Za-z0-9+/]{86}==$/);
  });

  it("refuses a key that is not a 32-byte seed", () => {
    expect(() => ed25519Signer("")).toThrow(BadReceiptKeyError);
    expect(() => ed25519Signer(Buffer.alloc(31).toString("base64"))).toThrow(BadReceiptKeyError);
    expect(() => ed25519Signer("not base64!")).toThrow(BadReceiptKeyError);
  });
});

describe("ed25519Keys", () => {
  const ours = ed25519Signer(newReceiptSeed());
  const old = ed25519Signer(newReceiptSeed());
  const theirs = ed25519Signer(newReceiptSeed());
  const keys = ed25519Keys([ours.publicKey.publicKey, old.publicKey.publicKey]);
  const hash = "c".repeat(64);

  it("accepts a signature from any key it knows", () => {
    expect(keys.verify(ours.keyId, hash, ours.sign(hash))).toBe("ok");
    expect(keys.verify(old.keyId, hash, old.sign(hash))).toBe("ok");
    expect(keys.publicKeys().map((k) => k.keyId)).toEqual([ours.keyId, old.keyId]);
  });

  it("refuses another message, another key, a mangled signature and an unknown key", () => {
    expect(keys.verify(ours.keyId, "d".repeat(64), ours.sign(hash))).toBe("bad");
    expect(keys.verify(ours.keyId, hash, theirs.sign(hash))).toBe("bad");
    expect(keys.verify(ours.keyId, hash, "AAAA")).toBe("bad");
    expect(keys.verify(ours.keyId, hash, "*".repeat(88))).toBe("bad");
    expect(keys.verify(theirs.keyId, hash, theirs.sign(hash))).toBe("unknown_key");
  });
});
