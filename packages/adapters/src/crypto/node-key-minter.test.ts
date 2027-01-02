import { KEY_PATTERN, storedPrefix } from "@ase/application";
import { describe, expect, it } from "vitest";
import { claudeCostMicroUsd } from "../claude/pricing";
import { nodeKeyHasher } from "./node-key-hasher";
import { nodeKeyMinter } from "./node-key-minter";

describe("nodeKeyMinter", () => {
  it("makes keys the agent routes accept, with the stored prefix and hash", () => {
    const { key, prefix, hash } = nodeKeyMinter.mint();
    const match = KEY_PATTERN.exec(key);
    expect(match).not.toBeNull();
    expect(prefix).toBe(storedPrefix(match![1]!));
    expect(hash).toBe(nodeKeyHasher.sha256Hex(key));
  });

  it("never makes the same key twice in a thousand", () => {
    const keys = new Set(Array.from({ length: 1000 }, () => nodeKeyMinter.mint().key));
    expect(keys.size).toBe(1000);
  });
});

describe("claudeCostMicroUsd", () => {
  it("prices Haiku 5.5 at $0.10 in and $0.50 out per million tokens, rounded up", () => {
    expect(claudeCostMicroUsd("claude-haiku-5-5", 100_000, 0)).toBe(10_000);
    expect(claudeCostMicroUsd("claude-haiku-5-5", 0, 1_000_000)).toBe(500_000);
    expect(claudeCostMicroUsd("claude-haiku-5-5", 412, 31)).toBe(57); // 41.2 + 15.5
    expect(claudeCostMicroUsd("claude-haiku-5-5", 0, 0)).toBe(0);
  });

  it("prices a prompt over 100K tokens at $0.50 in and $2.50 out, for the whole call", () => {
    expect(claudeCostMicroUsd("claude-haiku-5-5", 100_001, 0)).toBe(50_001);
    expect(claudeCostMicroUsd("claude-haiku-5-5", 200_000, 1_000)).toBe(102_500);
    expect(claudeCostMicroUsd("unknown-model", 200_000, 0)).toBe(100_000);
  });

  it("counts Gemini at its paid price, whatever longer name Google answers with", () => {
    expect(claudeCostMicroUsd("gemini-3.5-flash-lite", 400, 60)).toBe(270); // 120 + 150
    expect(claudeCostMicroUsd("gemini-3.5-flash-lite-001", 400, 60)).toBe(270);
    expect(claudeCostMicroUsd("gemini-3.5-flash-lite", 200_000, 0)).toBe(60_000);
  });

  it("$10 pays for about 140,000 checks of 400 tokens in and 60 out", () => {
    const perCheck = claudeCostMicroUsd("claude-haiku-5-5", 400, 60);
    expect(perCheck).toBe(70);
    expect(Math.floor(10_000_000 / perCheck)).toBe(142_857);
  });
});
