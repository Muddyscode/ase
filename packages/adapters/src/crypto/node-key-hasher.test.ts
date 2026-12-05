import { describe, expect, it } from "vitest";
import { nodeKeyHasher } from "./node-key-hasher";

describe("nodeKeyHasher", () => {
  it("is SHA-256 in lowercase hex", () => {
    // Known answer: SHA-256 of "abc".
    expect(nodeKeyHasher.sha256Hex("abc")).toBe(
      "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad",
    );
  });

  it("compares equal strings as equal and anything else as not", () => {
    const h = nodeKeyHasher.sha256Hex("key");
    expect(nodeKeyHasher.equal(h, h)).toBe(true);
    expect(nodeKeyHasher.equal(h, nodeKeyHasher.sha256Hex("kez"))).toBe(false);
    expect(nodeKeyHasher.equal(h, "short")).toBe(false);
  });
});
