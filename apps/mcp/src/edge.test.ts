import { createHash, generateKeyPairSync, sign } from "node:crypto";
import { receiptHashInput } from "@ase/domain";
import { describe, expect, it } from "vitest";
import { formatMoney, toMinor } from "./money-text.js";
import { checkEntry, type WireEntry, type WireKey } from "./verify-receipt.js";

describe("money at the edge", () => {
  it("reads decimals into minor units without floats", () => {
    expect(toMinor("20")).toBe("2000");
    expect(toMinor("20.5")).toBe("2050");
    expect(toMinor("20.05")).toBe("2005");
    expect(toMinor("0.10")).toBe("10");
    expect(toMinor("999999999999999.99")).toBe("99999999999999999");
  });

  it("refuses what is not a positive amount with at most 2 decimals", () => {
    for (const bad of ["0", "0.00", "-1", "20.005", "1e3", "20,00", "", "abc", " . "]) {
      expect(toMinor(bad)).toBeNull();
    }
  });

  it("formats dollars and naira with grouping", () => {
    expect(formatMoney("2000", "USD")).toBe("$20.00");
    expect(formatMoney("5", "USD")).toBe("$0.05");
    expect(formatMoney("100000000", "NGN")).toBe("N1,000,000.00");
    expect(formatMoney("0", "USD")).toBe("$0.00");
  });
});

describe("receipt check at the agent's edge", () => {
  const { publicKey, privateKey } = generateKeyPairSync("ed25519");
  const raw = publicKey.export({ format: "der", type: "spki" }).subarray(12);
  const key: WireKey = {
    keyId: createHash("sha256").update(raw).digest("hex").slice(0, 16),
    algorithm: "Ed25519",
    publicKey: raw.toString("base64"),
  };
  const canonical = JSON.stringify({ kind: "receipt", seq: "7", workspace_id: "ws-1" });
  const hash = createHash("sha256")
    .update(receiptHashInput({ workspaceId: "ws-1", seq: 7n, prevHash: "ab", canonical }), "utf8")
    .digest("hex");
  const entry: WireEntry = {
    seq: "7",
    kind: "receipt",
    canonical,
    hash,
    prevHash: "ab",
    signature: sign(null, Buffer.from(hash, "ascii"), privateKey).toString("base64"),
    keyId: key.keyId,
  };

  it("accepts an untouched entry", () => {
    expect(checkEntry(entry, [key])).toEqual({ seq: "7", ok: true });
  });

  it("catches a changed body, a changed link, a forged signature and a swapped key", () => {
    const problems = [
      checkEntry({ ...entry, canonical: canonical.replace("receipt", "addendum") }, [key]),
      checkEntry({ ...entry, prevHash: "cd" }, [key]),
      checkEntry({ ...entry, signature: Buffer.alloc(64).toString("base64") }, [key]),
      checkEntry(entry, [{ ...key, publicKey: Buffer.alloc(32, 1).toString("base64") }]),
      checkEntry(entry, []),
      checkEntry({ ...entry, seq: "8" }, [key]),
    ];
    for (const p of problems) expect(p.ok).toBe(false);
  });
});
