/**
 * Webhook secrets and signatures (unit 29).
 *
 * Secrets are sealed with AES-256-GCM before they reach the database
 * (ASSUMPTION, unit 29): `v1.<iv>.<tag>.<ciphertext>`, each part base64url.
 * The key is 32 random bytes, base64, in WEBHOOK_SECRET_KEY, held by the
 * API and the worker only. Signing needs the secret itself, so a hash
 * won't do; sealing it means a copy of the database alone can't forge a
 * webhook.
 */
import { createCipheriv, createDecipheriv, createHmac, randomBytes } from "node:crypto";
import type { SecretSealer, WebhookCrypto } from "@ase/application";

const b64 = (buf: Buffer) => buf.toString("base64url");
const unb64 = (text: string) => Buffer.from(text, "base64url");

/** Null if the key is missing or isn't 32 bytes: adding addresses then answers 503. */
export function aesGcmSealer(keyBase64: string | undefined): SecretSealer | null {
  if (keyBase64 === undefined || keyBase64 === "") return null;
  const key = Buffer.from(keyBase64, "base64");
  if (key.length !== 32) return null;
  return {
    seal(secret) {
      const iv = randomBytes(12);
      const cipher = createCipheriv("aes-256-gcm", key, iv);
      const body = Buffer.concat([cipher.update(secret, "utf8"), cipher.final()]);
      return `v1.${b64(iv)}.${b64(cipher.getAuthTag())}.${b64(body)}`;
    },
    open(sealed) {
      const [version, iv, tag, body] = sealed.split(".");
      if (version !== "v1" || iv === undefined || tag === undefined || body === undefined) {
        throw new Error("not a sealed webhook secret");
      }
      const decipher = createDecipheriv("aes-256-gcm", key, unb64(iv));
      decipher.setAuthTag(unb64(tag));
      return Buffer.concat([decipher.update(unb64(body)), decipher.final()]).toString("utf8");
    },
  };
}

export const nodeWebhookCrypto: WebhookCrypto = {
  newSecret: () => `whsec_${b64(randomBytes(32))}`,
  sign: (secret, timestamp, body) =>
    createHmac("sha256", secret).update(`${timestamp}.${body}`, "utf8").digest("hex"),
};
