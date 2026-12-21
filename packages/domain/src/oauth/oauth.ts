/**
 * Agents connect with OAuth (ADR 0019, option (a); unit 60's rules).
 *
 * Pure rules: what a client may register, what an authorization request
 * must carry, which redirect matches, and how long each thing lives. No
 * hashing or randomness here; the application layer brings those.
 */

/** What an OAuth agent can do: request payments and read receipts (ADR 0018). */
export const OAUTH_SCOPES = ["payments:create", "receipts:read"] as const;
export type OAuthScope = (typeof OAUTH_SCOPES)[number];

/** A request waits this long for a person to answer it (rule 6). */
export const REQUEST_TTL_MS = 10 * 60_000;
/** A code is exchanged within this, once (rule 6). */
export const CODE_TTL_MS = 5 * 60_000;
/** Access tokens are short (rule 5). */
export const ACCESS_TTL_MS = 60 * 60_000;
/** A refresh token lasts this long, and each one is used once (rule 5). */
export const REFRESH_TTL_MS = 30 * 24 * 60 * 60_000;

/** Registrations from one address in an hour (rule 7). */
export const REGISTRATIONS_PER_HOUR = 20;
export const MAX_REDIRECT_URIS = 5;
export const MAX_CLIENT_NAME = 100;
export const MAX_STATE = 1000;

/** The consent screen's starting limits, in US cents (rule 4). */
export const DEFAULT_MONTHLY_BUDGET_MINOR = 10_000n;
export const DEFAULT_PAYMENT_CAP_MINOR = 5_000n;
/** The most an owner can give a newly connected agent here; more on the rules screen. */
export const MAX_CONSENT_BUDGET_MINOR = 1_000_000n;

const LOOPBACK = new Set(["localhost", "127.0.0.1", "[::1]"]);

/** The fields of a WHATWG URL these rules read. */
interface ParsedUrl {
  readonly protocol: string;
  readonly hostname: string;
  readonly host: string;
  readonly pathname: string;
  readonly search: string;
  readonly hash: string;
  readonly username: string;
  readonly password: string;
}

/**
 * The WHATWG URL parser is pure and in every runtime this ships to, but the
 * domain package loads no platform types, so it is reached through
 * globalThis with only the fields above.
 */
const UrlParser = (globalThis as unknown as { URL: new (input: string) => ParsedUrl }).URL;
const CHALLENGE = /^[A-Za-z0-9._~-]{43,128}$/;

export type UriCheck = { readonly ok: true; readonly loopback: boolean } | { readonly ok: false };

/**
 * A redirect URI a client may register: https anywhere, or http to this
 * computer only (OAuth 2.1, 2.3.1). No fragment, no credentials in it.
 */
export function checkRedirectUri(raw: string): UriCheck {
  if (raw.length > 2000) return { ok: false };
  const u = safeUrl(raw);
  if (u === null) return { ok: false };
  if (u.hash !== "" || raw.includes("#")) return { ok: false };
  if (u.username !== "" || u.password !== "") return { ok: false };
  const loopback = LOOPBACK.has(u.hostname);
  if (u.protocol === "https:") return { ok: true, loopback };
  if (u.protocol === "http:" && loopback) return { ok: true, loopback: true };
  return { ok: false };
}

/**
 * Whether a redirect URI in a request is one the client registered. Exact,
 * except that a loopback address may use any port (RFC 8252, 7.3).
 */
export function redirectMatches(registered: readonly string[], asked: string): boolean {
  if (registered.includes(asked)) return true;
  const a = safeUrl(asked);
  if (a === null || !LOOPBACK.has(a.hostname) || a.protocol !== "http:") return false;
  return registered.some((r) => {
    const u = safeUrl(r);
    return (
      u !== null &&
      u.protocol === "http:" &&
      u.hostname === a.hostname &&
      u.pathname === a.pathname &&
      u.search === a.search
    );
  });
}

function safeUrl(raw: string): ParsedUrl | null {
  try {
    return new UrlParser(raw);
  } catch {
    return null;
  }
}

/** "payments:create receipts:read", or nothing for both. Unknown scopes refuse. */
export function parseScopes(raw: string | null | undefined): readonly OAuthScope[] | null {
  if (raw === null || raw === undefined || raw.trim() === "") return OAUTH_SCOPES;
  const asked = [...new Set(raw.trim().split(/\s+/))];
  const known = new Set<string>(OAUTH_SCOPES);
  if (!asked.every((s) => known.has(s))) return null;
  return OAUTH_SCOPES.filter((s) => asked.includes(s));
}

export interface ClientRegistration {
  readonly name: string;
  readonly redirectUris: readonly string[];
}

export type RegistrationCheck =
  | { readonly ok: true; readonly client: ClientRegistration }
  | {
      readonly ok: false;
      readonly error: "invalid_redirect_uri" | "invalid_client_metadata";
      readonly description: string;
    };

/**
 * What a client may register (rule 7): public clients only, one to five
 * redirect URIs that pass checkRedirectUri, and a plain name.
 */
export function checkRegistration(body: {
  readonly client_name?: unknown;
  readonly redirect_uris?: unknown;
  readonly token_endpoint_auth_method?: unknown;
  readonly grant_types?: unknown;
  readonly response_types?: unknown;
}): RegistrationCheck {
  const bad = (description: string): RegistrationCheck => ({
    ok: false,
    error: "invalid_client_metadata",
    description,
  });
  const uris = body.redirect_uris;
  if (!Array.isArray(uris) || uris.length < 1 || uris.length > MAX_REDIRECT_URIS) {
    return {
      ok: false,
      error: "invalid_redirect_uri",
      description: `Send one to ${MAX_REDIRECT_URIS} redirect_uris.`,
    };
  }
  for (const u of uris) {
    if (typeof u !== "string" || !checkRedirectUri(u).ok) {
      return {
        ok: false,
        error: "invalid_redirect_uri",
        description: "Each redirect URI must be https, or http to localhost.",
      };
    }
  }
  const method = body.token_endpoint_auth_method;
  if (method !== undefined && method !== "none") {
    return bad("Only public clients: token_endpoint_auth_method must be none.");
  }
  const grants = body.grant_types;
  if (
    grants !== undefined &&
    (!Array.isArray(grants) ||
      !grants.every((g) => g === "authorization_code" || g === "refresh_token"))
  ) {
    return bad("grant_types may be authorization_code and refresh_token only.");
  }
  const responses = body.response_types;
  if (
    responses !== undefined &&
    (!Array.isArray(responses) || !responses.every((r) => r === "code"))
  ) {
    return bad("response_types may be code only.");
  }
  const rawName = typeof body.client_name === "string" ? plainText(body.client_name) : "";
  const name = rawName === "" ? "An MCP client" : rawName.slice(0, MAX_CLIENT_NAME);
  return { ok: true, client: { name, redirectUris: [...new Set(uris as string[])] } };
}

/** Strips control characters and squeezes spaces, so a name can't fake a line. */
// Control characters, zero-width marks and direction overrides.
// eslint-disable-next-line no-control-regex
const HIDDEN = /[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2066-\u2069]/g;

export function plainText(s: string): string {
  return s.replace(HIDDEN, " ").replace(/\s+/g, " ").trim();
}

export interface AuthorizeAsk {
  readonly responseType: string | null;
  readonly clientId: string | null;
  readonly redirectUri: string | null;
  readonly codeChallenge: string | null;
  readonly codeChallengeMethod: string | null;
  readonly state: string | null;
  readonly scope: string | null;
  readonly resource: string | null;
}

export interface RegisteredClient {
  readonly id: string;
  readonly name: string;
  readonly redirectUris: readonly string[];
}

/**
 * Checking an authorization request. Until the client and its redirect URI
 * are known good, a problem is shown to the person, never sent to the
 * redirect (RFC 6749, 4.1.2.1). After that, it goes back to the client.
 */
export type AuthorizeCheck =
  | { readonly kind: "show"; readonly message: string }
  | {
      readonly kind: "redirect_error";
      readonly redirectUri: string;
      readonly state: string | null;
      readonly error:
        "invalid_request" | "unsupported_response_type" | "invalid_scope" | "invalid_target";
      readonly description: string;
    }
  | {
      readonly kind: "ok";
      readonly redirectUri: string;
      readonly state: string | null;
      readonly codeChallenge: string;
      readonly scopes: readonly OAuthScope[];
      readonly resource: string;
    };

export function checkAuthorize(
  ask: AuthorizeAsk,
  client: RegisteredClient | null,
  ourResource: string,
): AuthorizeCheck {
  if (ask.clientId === null || client === null) {
    return { kind: "show", message: "This app is not registered with Àṣẹ." };
  }
  const redirectUri =
    ask.redirectUri ?? (client.redirectUris.length === 1 ? client.redirectUris[0] : undefined);
  if (redirectUri === undefined || !redirectMatches(client.redirectUris, redirectUri)) {
    return { kind: "show", message: "This app asked to return somewhere it did not register." };
  }
  const state = ask.state;
  const back = (
    error: Extract<AuthorizeCheck, { kind: "redirect_error" }>["error"],
    description: string,
  ): AuthorizeCheck => ({
    kind: "redirect_error",
    redirectUri,
    state: state !== null && state.length <= MAX_STATE ? state : null,
    error,
    description,
  });
  if (state !== null && state.length > MAX_STATE)
    return back("invalid_request", "state is too long.");
  if (ask.responseType !== "code")
    return back("unsupported_response_type", "Only response_type=code.");
  if (ask.codeChallengeMethod !== "S256")
    return back("invalid_request", "PKCE with S256 is required.");
  if (ask.codeChallenge === null || !CHALLENGE.test(ask.codeChallenge)) {
    return back("invalid_request", "code_challenge is missing or malformed.");
  }
  const scopes = parseScopes(ask.scope);
  if (scopes === null) return back("invalid_scope", "Only payments:create and receipts:read.");
  // MCP clients must name the server they want a token for (RFC 8707).
  const resource = ask.resource ?? ourResource;
  if (stripSlash(resource) !== stripSlash(ourResource)) {
    return back("invalid_target", "This server issues tokens for its own /mcp only.");
  }
  return {
    kind: "ok",
    redirectUri,
    state,
    codeChallenge: ask.codeChallenge,
    scopes,
    resource: ourResource,
  };
}

const stripSlash = (s: string) => s.replace(/\/+$/, "");

/** The host the consent screen names, and whether to warn that it is this computer (rule 9). */
export function redirectHost(uri: string): { readonly host: string; readonly loopback: boolean } {
  const u = safeUrl(uri);
  if (u === null) return { host: uri, loopback: false };
  return { host: u.host, loopback: LOOPBACK.has(u.hostname) };
}

export type ConsentLimits =
  | { readonly ok: true; readonly budgetMinor: bigint; readonly capMinor: bigint }
  | { readonly ok: false; readonly message: string };

/** The limits an owner gives a new connection (rule 4). Cents, US dollars. */
export function checkConsentLimits(budgetMinor: bigint, capMinor: bigint): ConsentLimits {
  if (budgetMinor <= 0n || capMinor <= 0n)
    return { ok: false, message: "Both limits must be above zero." };
  if (budgetMinor > MAX_CONSENT_BUDGET_MINOR) {
    return {
      ok: false,
      message: "Set at most $10,000 a month here; raise it later on the rules screen.",
    };
  }
  if (capMinor > budgetMinor)
    return { ok: false, message: "One payment can't be more than the month's budget." };
  return { ok: true, budgetMinor, capMinor };
}

/** The agent's name: the client's, plainly. */
export function agentNameFor(clientName: string): string {
  const name = plainText(clientName).slice(0, 60);
  return name === "" ? "Connected agent" : name;
}
