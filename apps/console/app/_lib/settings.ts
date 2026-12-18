/**
 * Where the console finds Supabase (sign-in) and the Àṣẹ API.
 *
 * The console is its own app with its own address and its own sign-in
 * (ADR 0016, rule 44). It shares the Supabase project with the dashboard,
 * because operators are people in the same user table, but its cookies
 * live on its own host, so a dashboard session never opens the console.
 *
 * Every value is read on the server at request time; the browser never
 * calls Supabase or the API, so the token never sits in page JavaScript.
 */
export interface ConsoleConfig {
  readonly supabaseUrl: string;
  readonly supabaseKey: string;
  readonly apiUrl: string;
}

type Env = Readonly<Record<string, string | undefined>>;

export function readConfig(env: Env = process.env): ConsoleConfig | null {
  const supabaseUrl = (env["SUPABASE_URL"] ?? "").trim();
  const supabaseKey = (env["SUPABASE_PUBLISHABLE_KEY"] ?? "").trim();
  const apiUrl = (env["ASE_API_URL"] ?? "").trim().replace(/\/+$/, "");
  if (supabaseUrl === "" || supabaseKey === "" || apiUrl === "") return null;
  return { supabaseUrl, supabaseKey, apiUrl };
}

/**
 * Where the email link sends people back to. ASE_CONSOLE_URL when set
 * (always, when hosted); otherwise the request's own host, outside
 * production only. Supabase also refuses any redirect not on its allow list.
 */
export function consoleOrigin(requestOrigin: string, env: Env = process.env): string | null {
  const configured = (env["ASE_CONSOLE_URL"] ?? "").trim().replace(/\/+$/, "");
  if (configured !== "") return configured;
  return env["NODE_ENV"] === "production" ? null : requestOrigin;
}

/**
 * The public site's address, for the Not found page's way home (rule 48:
 * the same page as the public site). Only an https address counts, so a
 * typo can never turn into a link somewhere odd. Unset means no link,
 * never a link to the console's own "/", which would show its sign-in.
 */
export function publicSite(env: Env = process.env): string | null {
  const raw = (env["ASE_SITE_URL"] ?? "").trim().replace(/\/+$/, "");
  if (raw === "") return null;
  try {
    const url = new URL(raw);
    if (url.protocol !== "https:" || url.username !== "" || url.password !== "") return null;
    return url.origin;
  } catch {
    return null;
  }
}

/**
 * Where to go after signing in: a path inside the console, never the
 * sign-in pages themselves, and never another site (an open redirect).
 */
export function safeNext(raw: string | null | undefined): string {
  if (raw === null || raw === undefined || raw === "") return "/";
  if (!raw.startsWith("/") || raw.includes("//") || raw.includes("\\")) return "/";
  if (/^\/(?:sign-in|auth)(?:[/?#]|$)/.test(raw)) return "/";
  if (raw.length > 512) return "/";
  return raw;
}

const secure = process.env["NODE_ENV"] === "production";

/** Supabase's session cookies: read by the server only. */
export const SESSION_COOKIE = { httpOnly: true, sameSite: "lax", path: "/", secure } as const;

/**
 * The console session's id (POST /v1/console/sessions). Strict: it is
 * never needed on a request that starts on another site. It lives no
 * longer than the session itself (rule 46: 8 hours); the API still
 * decides, and ends it sooner after 30 minutes without a request.
 */
export const CONSOLE_COOKIE = "ase-console-session";
export const CONSOLE_COOKIE_OPTIONS = {
  httpOnly: true,
  sameSite: "strict",
  path: "/",
  secure,
  maxAge: 8 * 60 * 60,
} as const;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** The cookie's value if it is a session id; anything else is ignored. */
export function sessionIdFrom(raw: string | undefined): string | null {
  return raw !== undefined && UUID.test(raw) ? raw.toLowerCase() : null;
}

/** A six-digit authenticator code, spaces allowed while typing. */
export function totpCode(raw: string): string | null {
  const digits = raw.replace(/\s+/g, "");
  return /^\d{6}$/.test(digits) ? digits : null;
}

export const EMAIL = /^[^\s@]{1,64}@[^\s@]{1,255}\.[^\s@]{2,}$/;
