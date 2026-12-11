import { createHmac } from "node:crypto";
import { E2E } from "./env";

const b64url = (s: string | Buffer) => Buffer.from(s).toString("base64url");

/** A Supabase-shaped access token, HS256, as the API's verifier expects. */
export function accessToken(userId: string, ttlSeconds = 3600): string {
  const now = Math.floor(Date.now() / 1000);
  const header = b64url(JSON.stringify({ alg: "HS256", typ: "JWT" }));
  const payload = b64url(
    JSON.stringify({
      iss: `${E2E.supabaseUrl}/auth/v1`,
      aud: "authenticated",
      sub: userId,
      role: "authenticated",
      iat: now,
      exp: now + ttlSeconds,
    }),
  );
  const sig = createHmac("sha256", E2E.jwtSecret)
    .update(`${header}.${payload}`)
    .digest("base64url");
  return `${header}.${payload}.${sig}`;
}

/**
 * The cookie @supabase/ssr writes after a magic link: the session as JSON,
 * base64url, prefixed "base64-". Valid for an hour, so the app never needs
 * to call Supabase to refresh it during the test.
 */
export function sessionCookie(userId: string): { name: string; value: string } {
  const token = accessToken(userId);
  const expiresAt = Math.floor(Date.now() / 1000) + 3600;
  const session = {
    access_token: token,
    token_type: "bearer",
    expires_in: 3600,
    expires_at: expiresAt,
    refresh_token: "e2e-refresh-token-unused",
    user: { id: userId, aud: "authenticated", role: "authenticated", email: "approver@e2e.local" },
  };
  return { name: E2E.cookieName, value: `base64-${b64url(JSON.stringify(session))}` };
}
