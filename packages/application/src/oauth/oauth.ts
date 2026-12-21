/**
 * Agents connect with OAuth (ADR 0019 (a); unit 60's rules): registering a
 * client, checking an authorization request, the consent screen's answer,
 * and the token endpoint. The rules themselves are in @ase/domain; this
 * file brings randomness, hashing and the store.
 */
import {
  ACCESS_TTL_MS,
  agentNameFor,
  checkAuthorize,
  checkConsentLimits,
  checkRegistration,
  redirectHost,
  type AuthorizeAsk,
  type OAuthScope,
} from "@ase/domain";
import type { KeyHasher } from "../ports";
import type { ConsentWorkspace, OAuthRandom, OAuthStore, Redirect } from "./ports";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const CLIENT_ID = /^ase_cl_[A-Za-z0-9]{24}$/;
const REFRESH_TOKEN = /^ase_rt_[A-Za-z0-9]{40}$/;
const CODE = /^ase_cd_[A-Za-z0-9]{40}$/;
const VERIFIER = /^[A-Za-z0-9._~-]{43,128}$/;

export interface OAuthDeps {
  readonly store: OAuthStore;
  readonly random: OAuthRandom;
  readonly hasher: KeyHasher;
}

// --- Registering (rule 7) ------------------------------------------------------

export type RegisterOutcome =
  | {
      readonly kind: "registered";
      readonly clientId: string;
      readonly name: string;
      readonly redirectUris: readonly string[];
    }
  | { readonly kind: "invalid"; readonly error: string; readonly description: string }
  | { readonly kind: "limited" };

export function registerClient(deps: OAuthDeps) {
  return async (body: Record<string, unknown>, fromAddress: string): Promise<RegisterOutcome> => {
    const checked = checkRegistration(body);
    if (!checked.ok)
      return { kind: "invalid", error: checked.error, description: checked.description };
    const clientId = `ase_cl_${deps.random.alnum(24)}`;
    const ok = await deps.store.registerClient(
      clientId,
      checked.client.name,
      checked.client.redirectUris,
      deps.hasher.sha256Hex(`oauth-register:${fromAddress}`),
    );
    if (!ok) return { kind: "limited" };
    return { kind: "registered", clientId, ...checked.client };
  };
}

// --- Authorizing ---------------------------------------------------------------

export type AuthorizeOutcome =
  | { readonly kind: "show"; readonly message: string }
  | { readonly kind: "redirect"; readonly to: string }
  | { readonly kind: "consent"; readonly requestId: string };

/**
 * Adds query parameters to a redirect URI, keeping any it already has.
 * Registered URIs never carry a fragment (checkRedirectUri), so appending
 * is safe.
 */
export function withParams(uri: string, params: Record<string, string | null>): string {
  const pairs = Object.entries(params)
    .filter((e): e is [string, string] => e[1] !== null)
    .map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(v)}`);
  if (pairs.length === 0) return uri;
  return `${uri}${uri.includes("?") ? "&" : "?"}${pairs.join("&")}`;
}

export function authorize(deps: Pick<OAuthDeps, "store">) {
  return async (
    ask: AuthorizeAsk,
    ourResource: string,
    issuer: string,
  ): Promise<AuthorizeOutcome> => {
    const client =
      ask.clientId !== null && CLIENT_ID.test(ask.clientId)
        ? await deps.store.client(ask.clientId)
        : null;
    const checked = checkAuthorize(ask, client, ourResource);
    if (checked.kind === "show") return checked;
    if (checked.kind === "redirect_error") {
      return {
        kind: "redirect",
        to: withParams(checked.redirectUri, {
          error: checked.error,
          error_description: checked.description,
          state: checked.state,
          iss: issuer,
        }),
      };
    }
    if (client === null) return { kind: "show", message: "This app is not registered with Àṣẹ." };
    const requestId = await deps.store.start({
      client: client.id,
      redirectUri: checked.redirectUri,
      codeChallenge: checked.codeChallenge,
      scopes: checked.scopes,
      state: checked.state,
      resource: checked.resource,
    });
    return { kind: "consent", requestId };
  };
}

// --- The consent screen (rules 1 to 4, 9) --------------------------------------

export interface ConsentView {
  readonly requestId: string;
  readonly clientName: string;
  readonly redirectHost: string;
  /** Warn: the app returns to this computer, so its name can't be checked (rule 9). */
  readonly loopback: boolean;
  readonly scopes: readonly OAuthScope[];
  readonly expiresAtMs: number;
  readonly workspaces: readonly ConsentWorkspace[];
}

export function consentView(deps: Pick<OAuthDeps, "store">) {
  return async (userId: string, requestId: string): Promise<ConsentView | null> => {
    if (!UUID.test(requestId)) return null;
    const r = await deps.store.request(requestId.toLowerCase());
    if (r === null) return null;
    const host = redirectHost(r.redirectUri);
    return {
      requestId: r.id,
      clientName: agentNameFor(r.clientName),
      redirectHost: host.host,
      loopback: host.loopback,
      scopes: r.scopes,
      expiresAtMs: r.expiresAtMs,
      workspaces: await deps.store.workspaces(userId),
    };
  };
}

export type ConsentAnswer =
  | { readonly kind: "redirect"; readonly to: string }
  | { readonly kind: "not_found" }
  | { readonly kind: "refused"; readonly message: string };

export function approveConsent(deps: OAuthDeps) {
  return async (
    userId: string,
    requestId: string,
    input: {
      readonly workspaceId: string;
      readonly budgetMinor: bigint;
      readonly capMinor: bigint;
    },
    issuer: string,
  ): Promise<ConsentAnswer> => {
    if (!UUID.test(requestId) || !UUID.test(input.workspaceId)) return { kind: "not_found" };
    const limits = checkConsentLimits(input.budgetMinor, input.capMinor);
    if (!limits.ok) return { kind: "refused", message: limits.message };
    const code = `ase_cd_${deps.random.alnum(40)}`;
    const out = await deps.store.approve({
      userId,
      requestId: requestId.toLowerCase(),
      workspaceId: input.workspaceId.toLowerCase(),
      budgetMinor: limits.budgetMinor,
      capMinor: limits.capMinor,
      codeHash: deps.hasher.sha256Hex(code),
      keyPrefix: `ase_oa_${deps.random.alnum(12)}`,
      // A hash of something nobody keeps: this row can never sign in as a key.
      keyHash: deps.hasher.sha256Hex(deps.random.alnum(40)),
    });
    switch (out.kind) {
      case "approved":
        return { kind: "redirect", to: back(out, { code, iss: issuer }) };
      case "not_found":
        return { kind: "not_found" };
      case "answered":
        return { kind: "refused", message: "This request was already answered, or it expired." };
      case "not_owner":
        return {
          kind: "refused",
          message: "Only an owner of that workspace can connect an agent.",
        };
      case "not_sandbox":
        return {
          kind: "refused",
          message: "Agents connect to an active sandbox for now. Live workspaces come later.",
        };
      case "invalid":
        return { kind: "refused", message: "Those limits are out of range." };
    }
  };
}

export function denyConsent(deps: Pick<OAuthDeps, "store">) {
  return async (userId: string, requestId: string, issuer: string): Promise<ConsentAnswer> => {
    if (!UUID.test(requestId)) return { kind: "not_found" };
    const out = await deps.store.deny(userId, requestId.toLowerCase());
    if (out === null) return { kind: "not_found" };
    return {
      kind: "redirect",
      to: back(out, {
        error: "access_denied",
        error_description: "The person said no.",
        iss: issuer,
      }),
    };
  };
}

const back = (r: Redirect, params: Record<string, string>) =>
  withParams(r.redirectUri, { ...params, state: r.state });

// --- The token endpoint (rules 5 and 6) ----------------------------------------

export type TokenOutcome =
  | {
      readonly kind: "issued";
      readonly accessToken: string;
      readonly refreshToken: string;
      readonly expiresIn: number;
      readonly scope: string;
    }
  | {
      readonly kind: "error";
      readonly status: 400 | 401;
      readonly error:
        | "invalid_request"
        | "invalid_client"
        | "invalid_grant"
        | "unsupported_grant_type"
        | "invalid_target";
      readonly description: string;
    };

const err = (
  error: Extract<TokenOutcome, { kind: "error" }>["error"],
  description: string,
  status: 400 | 401 = 400,
): TokenOutcome => ({ kind: "error", status, error, description });

/** base64url of the bytes a hex string spells (RFC 7636, S256). */
export function hexToBase64Url(hex: string): string {
  const A = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
  const bytes: number[] = [];
  for (let i = 0; i < hex.length; i += 2) bytes.push(parseInt(hex.slice(i, i + 2), 16));
  let out = "";
  for (let i = 0; i < bytes.length; i += 3) {
    const [a = 0, b = 0, c = 0] = [bytes[i], bytes[i + 1], bytes[i + 2]];
    const n = (a << 16) | (b << 8) | c;
    out += A[(n >> 18) & 63]! + A[(n >> 12) & 63]!;
    if (i + 1 < bytes.length) out += A[(n >> 6) & 63]!;
    if (i + 2 < bytes.length) out += A[n & 63]!;
  }
  return out;
}

export function token(deps: OAuthDeps) {
  const pair = () => ({
    access: `ase_at_${deps.random.alnum(40)}`,
    refresh: `ase_rt_${deps.random.alnum(40)}`,
  });
  const issued = (
    p: { access: string; refresh: string },
    scopes: readonly string[],
  ): TokenOutcome => ({
    kind: "issued",
    accessToken: p.access,
    refreshToken: p.refresh,
    expiresIn: ACCESS_TTL_MS / 1000,
    scope: scopes.join(" "),
  });

  return async (
    form: Readonly<Record<string, string | undefined>>,
    ourResource: string,
  ): Promise<TokenOutcome> => {
    const clientId = form["client_id"];
    if (clientId === undefined || !CLIENT_ID.test(clientId)) {
      return err("invalid_client", "Send client_id.", 401);
    }
    const client = await deps.store.client(clientId);
    if (client === null) return err("invalid_client", "Unknown client.", 401);
    const resource = form["resource"];
    if (
      resource !== undefined &&
      resource.replace(/\/+$/, "") !== ourResource.replace(/\/+$/, "")
    ) {
      return err("invalid_target", "This server issues tokens for its own /mcp only.");
    }

    if (form["grant_type"] === "authorization_code") {
      const code = form["code"] ?? "";
      const verifier = form["code_verifier"] ?? "";
      if (!CODE.test(code) || !VERIFIER.test(verifier)) {
        return err("invalid_request", "Send code and code_verifier.");
      }
      const codeHash = deps.hasher.sha256Hex(code);
      const found = await deps.store.code(codeHash);
      if (
        found === null ||
        found.client !== client.id ||
        found.redirectUri !== form["redirect_uri"] ||
        !deps.hasher.equal(hexToBase64Url(deps.hasher.sha256Hex(verifier)), found.codeChallenge)
      ) {
        return err("invalid_grant", "That code can't be used.");
      }
      const p = pair();
      const out = await deps.store.redeem(
        codeHash,
        deps.hasher.sha256Hex(p.access),
        deps.hasher.sha256Hex(p.refresh),
      );
      return out === null
        ? err("invalid_grant", "That code can't be used.")
        : issued(p, out.scopes);
    }

    if (form["grant_type"] === "refresh_token") {
      const old = form["refresh_token"] ?? "";
      if (!REFRESH_TOKEN.test(old)) return err("invalid_request", "Send refresh_token.");
      const p = pair();
      const out = await deps.store.refresh(
        deps.hasher.sha256Hex(old),
        client.id,
        deps.hasher.sha256Hex(p.access),
        deps.hasher.sha256Hex(p.refresh),
      );
      return out === null
        ? err("invalid_grant", "That refresh token can't be used. Connect again.")
        : issued(p, out.scopes);
    }

    return err("unsupported_grant_type", "authorization_code or refresh_token only.");
  };
}
