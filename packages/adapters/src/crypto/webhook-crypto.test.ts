import { createHmac, randomBytes } from "node:crypto";
import { describe, expect, it } from "vitest";
import { aesGcmSealer, nodeWebhookCrypto } from "./webhook-crypto";

const KEY = randomBytes(32).toString("base64");

describe("aesGcmSealer", () => {
  it("opens what it sealed, and seals the same secret differently each time", () => {
    const sealer = aesGcmSealer(KEY)!;
    const a = sealer.seal("whsec_abc");
    const b = sealer.seal("whsec_abc");
    expect(a).not.toBe(b);
    expect(a).not.toContain("whsec_abc");
    expect(sealer.open(a)).toBe("whsec_abc");
  });

  it("refuses text that was changed or sealed with another key", () => {
    const sealed = aesGcmSealer(KEY)!.seal("whsec_abc");
    const other = aesGcmSealer(randomBytes(32).toString("base64"))!;
    expect(() => other.open(sealed)).toThrow();
    const parts = sealed.split(".");
    const flipped = [parts[0], parts[1], parts[2], "A" + parts[3]!.slice(1)].join(".");
    expect(() => aesGcmSealer(KEY)!.open(flipped)).toThrow();
    expect(() => aesGcmSealer(KEY)!.open("plain")).toThrow(/not a sealed/);
  });

  it("is off without a 32-byte key", () => {
    expect(aesGcmSealer(undefined)).toBeNull();
    expect(aesGcmSealer("")).toBeNull();
    expect(aesGcmSealer(randomBytes(16).toString("base64"))).toBeNull();
  });

  it("keeps a sealed secret short enough for the 0036 column", () => {
    const sealed = aesGcmSealer(KEY)!.seal(nodeWebhookCrypto.newSecret());
    expect(sealed.length).toBeGreaterThanOrEqual(40);
    expect(sealed.length).toBeLessThanOrEqual(400);
  });
});

describe("nodeWebhookCrypto", () => {
  it("makes long, distinct secrets", () => {
    const a = nodeWebhookCrypto.newSecret();
    expect(a).toMatch(/^whsec_[A-Za-z0-9_-]{43}$/);
    expect(nodeWebhookCrypto.newSecret()).not.toBe(a);
  });

  it("signs timestamp.body with HMAC-SHA256, as an agent would check it", () => {
    const expected = createHmac("sha256", "whsec_x").update('1700000000.{"a":1}').digest("hex");
    expect(nodeWebhookCrypto.sign("whsec_x", 1_700_000_000, '{"a":1}')).toBe(expected);
  });
});
