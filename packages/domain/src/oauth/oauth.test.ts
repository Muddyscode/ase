import { describe, expect, it } from "vitest";
import {
  agentNameFor,
  checkAuthorize,
  checkConsentLimits,
  checkRedirectUri,
  checkRegistration,
  parseScopes,
  plainText,
  redirectHost,
  redirectMatches,
  type AuthorizeAsk,
} from "./oauth";

const MCP = "https://ase-api.vercel.app/mcp";
const CHALLENGE = "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM";
const client = {
  id: "c1",
  name: "Claude",
  redirectUris: ["https://claude.ai/api/mcp/auth_callback", "http://localhost:33418/callback"],
};
const ask = (over: Partial<AuthorizeAsk> = {}): AuthorizeAsk => ({
  responseType: "code",
  clientId: "ase_cl_x",
  redirectUri: "https://claude.ai/api/mcp/auth_callback",
  codeChallenge: CHALLENGE,
  codeChallengeMethod: "S256",
  state: "abc",
  scope: null,
  resource: MCP,
  ...over,
});

describe("redirect URIs", () => {
  it("takes https anywhere and http only to this computer", () => {
    expect(checkRedirectUri("https://claude.ai/cb")).toEqual({ ok: true, loopback: false });
    expect(checkRedirectUri("http://127.0.0.1:9000/cb")).toEqual({ ok: true, loopback: true });
    expect(checkRedirectUri("http://example.com/cb").ok).toBe(false);
    expect(checkRedirectUri("javascript:alert(1)").ok).toBe(false);
    expect(checkRedirectUri("https://claude.ai/cb#x").ok).toBe(false);
    expect(checkRedirectUri("https://me:pw@claude.ai/cb").ok).toBe(false);
    expect(checkRedirectUri("not a url").ok).toBe(false);
  });

  it("matches exactly, but lets a loopback address change its port", () => {
    expect(redirectMatches(client.redirectUris, "https://claude.ai/api/mcp/auth_callback")).toBe(
      true,
    );
    expect(redirectMatches(client.redirectUris, "https://claude.ai/api/mcp/auth_callback/")).toBe(
      false,
    );
    expect(redirectMatches(client.redirectUris, "http://localhost:5000/callback")).toBe(true);
    expect(redirectMatches(client.redirectUris, "http://localhost:5000/other")).toBe(false);
    expect(redirectMatches(client.redirectUris, "https://evil.example/cb")).toBe(false);
  });
});

describe("registration", () => {
  it("keeps a plain name and the redirect URIs once each", () => {
    const r = checkRegistration({
      client_name: "Claude\u202e\n evil",
      redirect_uris: ["https://claude.ai/cb", "https://claude.ai/cb"],
    });
    expect(r).toEqual({
      ok: true,
      client: { name: "Claude evil", redirectUris: ["https://claude.ai/cb"] },
    });
  });

  it("refuses secrets, other grants and bad redirects", () => {
    expect(checkRegistration({ redirect_uris: [] }).ok).toBe(false);
    expect(checkRegistration({ redirect_uris: ["http://example.com/cb"] }).ok).toBe(false);
    expect(
      checkRegistration({
        redirect_uris: ["https://a.b/c"],
        token_endpoint_auth_method: "client_secret_basic",
      }).ok,
    ).toBe(false);
    expect(
      checkRegistration({ redirect_uris: ["https://a.b/c"], grant_types: ["client_credentials"] })
        .ok,
    ).toBe(false);
    expect(checkRegistration({ redirect_uris: Array(6).fill("https://a.b/c") }).ok).toBe(false);
  });

  it("names a nameless client", () => {
    expect(checkRegistration({ redirect_uris: ["https://a.b/c"] })).toMatchObject({
      ok: true,
      client: { name: "An MCP client" },
    });
  });
});

describe("scopes", () => {
  it("defaults to both, keeps order and refuses anything else", () => {
    expect(parseScopes(null)).toEqual(["payments:create", "receipts:read"]);
    expect(parseScopes("receipts:read")).toEqual(["receipts:read"]);
    expect(parseScopes("receipts:read payments:create")).toEqual([
      "payments:create",
      "receipts:read",
    ]);
    expect(parseScopes("webhooks:manage")).toBeNull();
  });
});

describe("checkAuthorize", () => {
  it("accepts a good request", () => {
    expect(checkAuthorize(ask(), client, MCP)).toMatchObject({
      kind: "ok",
      codeChallenge: CHALLENGE,
      resource: MCP,
      state: "abc",
    });
  });

  it("shows, never redirects, an unknown client or an unregistered redirect", () => {
    expect(checkAuthorize(ask(), null, MCP).kind).toBe("show");
    expect(checkAuthorize(ask({ redirectUri: "https://evil.example/cb" }), client, MCP).kind).toBe(
      "show",
    );
  });

  it("sends other problems back to the client, with its state", () => {
    expect(checkAuthorize(ask({ codeChallengeMethod: "plain" }), client, MCP)).toMatchObject({
      kind: "redirect_error",
      error: "invalid_request",
      state: "abc",
    });
    expect(checkAuthorize(ask({ codeChallenge: null }), client, MCP)).toMatchObject({
      error: "invalid_request",
    });
    expect(checkAuthorize(ask({ responseType: "token" }), client, MCP)).toMatchObject({
      error: "unsupported_response_type",
    });
    expect(checkAuthorize(ask({ scope: "webhooks:manage" }), client, MCP)).toMatchObject({
      error: "invalid_scope",
    });
    expect(
      checkAuthorize(ask({ resource: "https://other.example/mcp" }), client, MCP),
    ).toMatchObject({
      error: "invalid_target",
    });
  });

  it("takes a missing resource as ours, and a trailing slash as the same", () => {
    expect(checkAuthorize(ask({ resource: null }), client, MCP).kind).toBe("ok");
    expect(checkAuthorize(ask({ resource: `${MCP}/` }), client, MCP).kind).toBe("ok");
  });
});

describe("the consent screen's words and limits", () => {
  it("names the redirect host and warns for this computer", () => {
    expect(redirectHost("https://claude.ai/cb")).toEqual({ host: "claude.ai", loopback: false });
    expect(redirectHost("http://localhost:33418/cb")).toEqual({
      host: "localhost:33418",
      loopback: true,
    });
  });

  it("checks the limits an owner sets", () => {
    expect(checkConsentLimits(10_000n, 5_000n)).toEqual({
      ok: true,
      budgetMinor: 10_000n,
      capMinor: 5_000n,
    });
    expect(checkConsentLimits(0n, 0n).ok).toBe(false);
    expect(checkConsentLimits(1_000n, 5_000n).ok).toBe(false);
    expect(checkConsentLimits(2_000_000n, 5_000n).ok).toBe(false);
  });

  it("makes a plain agent name", () => {
    expect(agentNameFor("  Claude  ")).toBe("Claude");
    expect(agentNameFor("\u0000")).toBe("Connected agent");
    expect(plainText("a\tb\nc")).toBe("a b c");
  });
});
