/** KeyHasher over node:crypto: SHA-256 and a constant-time comparison. */
import { createHash, timingSafeEqual } from "node:crypto";
import type { KeyHasher } from "@ase/application";

export const nodeKeyHasher: KeyHasher = {
  sha256Hex: (text) => createHash("sha256").update(text, "utf8").digest("hex"),
  equal: (a, b) => {
    const x = Buffer.from(a, "utf8");
    const y = Buffer.from(b, "utf8");
    // Lengths are public (both are 64-character hex); the contents are not.
    return x.length === y.length && timingSafeEqual(x, y);
  },
};
