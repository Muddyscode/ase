/**
 * Where the dashboard finds Supabase (sign-in) and the Àṣẹ API.
 *
 * The publishable key is public by design: Supabase hands it to browsers.
 * ASE_API_URL is read on the server only; the browser never calls the API
 * directly, so the API needs no CORS and the token never sits in page JS.
 */
export interface DashboardConfig {
  readonly supabaseUrl: string;
  readonly supabaseKey: string;
  readonly apiUrl: string;
}

export function readConfig(
  env: Readonly<Record<string, string | undefined>> = process.env,
): DashboardConfig | null {
  const supabaseUrl = env["NEXT_PUBLIC_SUPABASE_URL"] ?? "";
  const supabaseKey = env["NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY"] ?? "";
  const apiUrl = (env["ASE_API_URL"] ?? "").replace(/\/+$/, "");
  if (supabaseUrl === "" || supabaseKey === "" || apiUrl === "") return null;
  return { supabaseUrl, supabaseKey, apiUrl };
}

/**
 * Where to go after signing in. Only a path inside the dashboard, so a
 * crafted link cannot send someone to another site with a fresh session
 * (an open redirect).
 */
export function safeNext(raw: string | null | undefined): string {
  if (raw === null || raw === undefined) return "/app";
  if (!/^\/app(?:[/?#]|$)/.test(raw)) return "/app";
  if (raw.includes("//") || raw.includes("\\")) return "/app";
  return raw;
}

/** The Idempotency-Key the API accepts (ADR 0013). */
export const IDEMPOTENCY_KEY = /^[A-Za-z0-9_.:-]{8,128}$/;

/**
 * The session cookies' options. httpOnly: only the server reads the session
 * (this app has no browser Supabase client), so page JavaScript, and any
 * script injected into it, cannot read the token.
 */
export const SESSION_COOKIE = {
  httpOnly: true,
  sameSite: "lax",
  path: "/",
  secure: process.env["NODE_ENV"] === "production",
} as const;

/**
 * Where a magic link sends people back to. ASE_SITE_URL when set (always,
 * when hosted); otherwise the request's own host, outside production only.
 * Supabase also refuses any redirect not on its allow list.
 */
export function siteOrigin(
  requestOrigin: string,
  env: Readonly<Record<string, string | undefined>> = process.env,
): string | null {
  const configured = (env["ASE_SITE_URL"] ?? "").replace(/\/+$/, "");
  if (configured !== "") return configured;
  return env["NODE_ENV"] === "production" ? null : requestOrigin;
}
