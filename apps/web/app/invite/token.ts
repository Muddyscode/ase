/**
 * The invitation token travels in the link's #fragment, so it never reaches
 * a server log. The page keeps it in this browser while the person signs in
 * (the magic link brings them back here), then forgets it.
 */

export const TOKEN_KEY = "ase.invitation";
/** Invitations last 7 days (rule 10); a kept token is dropped after that. */
export const KEEP_MS = 7 * 24 * 60 * 60 * 1000;
const TOKEN = /^[A-Za-z0-9_-]{32,128}$/;

export function isToken(raw: string): boolean {
  return TOKEN.test(raw);
}

/** "#abc…" → "abc…", or null when the fragment is not a token. */
export function tokenFromHash(hash: string): string | null {
  const raw = hash.startsWith("#") ? hash.slice(1) : hash;
  return isToken(raw) ? raw : null;
}

/** What the page stores: the token and when it was kept. */
export function keep(token: string, nowMs: number): string {
  return JSON.stringify({ token, at: nowMs });
}

/** The kept token, or null when there is none, it is spoiled or too old. */
export function kept(stored: string | null, nowMs: number): string | null {
  if (stored === null) return null;
  let value: unknown;
  try {
    value = JSON.parse(stored);
  } catch {
    return null;
  }
  if (typeof value !== "object" || value === null) return null;
  const { token, at } = value as { token?: unknown; at?: unknown };
  if (typeof token !== "string" || typeof at !== "number") return null;
  if (!isToken(token) || nowMs - at > KEEP_MS || at > nowMs + 60_000) return null;
  return token;
}
