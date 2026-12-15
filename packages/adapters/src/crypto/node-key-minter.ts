/**
 * Makes agent keys (ADR 0006): ase_sk_<12>_<32>, letters and digits from
 * node:crypto. The stored prefix is "ase_" plus the 12 characters and the
 * stored hash is SHA-256 of the whole key; the key itself is returned once.
 */
import { createHash, randomInt } from "node:crypto";
import { storedPrefix, type KeyMinter } from "@ase/application";

const ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789";

const alnum = (n: number): string => {
  let out = "";
  for (let i = 0; i < n; i++) out += ALPHABET[randomInt(ALPHABET.length)];
  return out;
};

export const nodeKeyMinter: KeyMinter = {
  mint() {
    const twelve = alnum(12);
    const key = `ase_sk_${twelve}_${alnum(32)}`;
    return {
      key,
      prefix: storedPrefix(twelve),
      hash: createHash("sha256").update(key, "utf8").digest("hex"),
    };
  },
};
