/** Letters and digits from node:crypto, for OAuth codes and tokens (migration 0047). */
import { randomInt } from "node:crypto";
import type { OAuthRandom } from "@ase/application";

const ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789";

export const nodeOAuthRandom: OAuthRandom = {
  alnum(length) {
    let out = "";
    for (let i = 0; i < length; i++) out += ALPHABET[randomInt(ALPHABET.length)];
    return out;
  },
};
