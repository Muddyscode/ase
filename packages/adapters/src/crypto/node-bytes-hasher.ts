/** SHA-256 over bytes, for checking a downloaded paper (unit 30). */
import { createHash } from "node:crypto";
import type { BytesHasher } from "@ase/application";

export const nodeBytesHasher: BytesHasher = {
  sha256: (bytes) => Promise.resolve(createHash("sha256").update(bytes).digest("hex")),
};
