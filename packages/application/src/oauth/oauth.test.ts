/* eslint-disable @typescript-eslint/require-await -- the fakes answer at once, but must keep the ports' async shape. */
import type { RegisteredClient } from "@ase/domain";
import { describe, expect, it } from "vitest";
import type { KeyHasher } from "../ports";
import {
  approveConsent,
  authorize,
  consentView,
  denyConsent,
  hexToBase64Url,
  registerClient,
  token,
  withParams,
  type OAuthDeps,
} from "./oauth";
import type { OAuthStore } from "./ports";

const MCP = "https://ase.test/mcp";
const ISS = "https://ase.test";
const VERIFIER = "dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk";
const CHALLENGE = "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM";
const OWNER = "11111111-1111-4111-8111-111111111111";
const WS = "22222222-2222-4222-8222-222222222222";

/** SHA-256 for the RFC 7636 vector; a plain, distinct stand-in for anything else. */
const hasher: KeyHasher = {
  sha256Hex: (s) =>
    s === VERIFIER
      ? "13d31e961a1ad8ec2f16b10c4c982e0876a878ad6df144566ee1894acb70f9c3"
      : [...s].map((c) => c.charCodeAt(0).toString(16).padStart(2, "0")).join(""),
  equal: (a, b) => a === b,
};

let counter = 0;
const random = {
  alnum: (n: number) => {
    counter += 1;
    return `r${counter}`.padEnd(n, "x").slice(0, n);
  },
};

/** An in-memory store that keeps migration 0047's rules that matter here. */
function memoryStore() {
  const clients = new Map<string, RegisteredClient & { clientId: string }>();
  const requests = new Map<
    string,
    {
      client: string;
      redirectUri: string;
      challenge: string;
      state: string | null;
      answered: boolean;
      scopes: string[];
    }
  >();
  const codes = new Map<string, { request: string; key: string; used: boolean }>();
  const tokens = new Map<string, { key: string; kind: "access" | "refresh"; used: boolean }>();
  const revoked = new Set<string>();
  let n = 0;
  const store: OAuthStore = {
    async registerClient(clientId, name, redirectUris) {
      clients.set(clientId, { id: `c${++n}`, clientId, name, redirectUris });
      return true;
    },
    async client(clientId) {
      const c = clients.get(clientId);
      return c === undefined ? null : { id: c.id, name: c.name, redirectUris: c.redirectUris };
    },
    async start(i) {
      const id = `00000000-0000-4000-8000-${String(++n).padStart(12, "0")}`;
      requests.set(id, {
        client: i.client,
        redirectUri: i.redirectUri,
        challenge: i.codeChallenge,
        state: i.state,
        answered: false,
        scopes: [...i.scopes],
      });
      return id;
    },
    async request(id) {
      const r = requests.get(id);
      if (r === undefined || r.answered) return null;
      const c = [...clients.values()].find((x) => x.id === r.client);
      return {
        id,
        clientName: c?.name ?? "",
        redirectUri: r.redirectUri,
        scopes: ["payments:create", "receipts:read"],
        expiresAtMs: Date.now() + 600_000,
      };
    },
    async workspaces() {
      return [{ id: WS, name: "Sandbox", kind: "sandbox", usable: true }];
    },
    async approve(i) {
      const r = requests.get(i.requestId);
      if (r === undefined) return { kind: "not_found" };
      if (r.answered) return { kind: "answered" };
      if (i.userId !== OWNER) return { kind: "not_owner" };
      r.answered = true;
      const key = `k${++n}`;
      codes.set(i.codeHash, { request: i.requestId, key, used: false });
      return { kind: "approved", redirectUri: r.redirectUri, state: r.state };
    },
    async deny(_user, id) {
      const r = requests.get(id);
      if (r === undefined || r.answered) return null;
      r.answered = true;
      return { redirectUri: r.redirectUri, state: r.state };
    },
    async code(hash) {
      const c = codes.get(hash);
      if (c === undefined) return null;
      const r = requests.get(c.request);
      if (r === undefined) return null;
      return {
        client: r.client,
        redirectUri: r.redirectUri,
        codeChallenge: r.challenge,
        resource: MCP,
      };
    },
    async redeem(hash, access, refresh) {
      const c = codes.get(hash);
      if (c === undefined) return null;
      if (c.used) {
        revoked.add(c.key);
        return null;
      }
      c.used = true;
      tokens.set(access, { key: c.key, kind: "access", used: false });
      tokens.set(refresh, { key: c.key, kind: "refresh", used: false });
      return { keyId: c.key, scopes: ["payments:create", "receipts:read"] };
    },
    async refresh(old, _client, access, refresh) {
      const t = tokens.get(old);
      if (t === undefined || t.kind !== "refresh" || revoked.has(t.key)) return null;
      if (t.used) {
        revoked.add(t.key);
        return null;
      }
      t.used = true;
      tokens.set(access, { key: t.key, kind: "access", used: false });
      tokens.set(refresh, { key: t.key, kind: "refresh", used: false });
      return { keyId: t.key, scopes: ["payments:create", "receipts:read"] };
    },
  };
  return { store, revoked };
}

async function connected() {
  const mem = memoryStore();
  const deps: OAuthDeps = { store: mem.store, random, hasher };
  const reg = await registerClient(deps)(
    { client_name: "Claude", redirect_uris: ["https://claude.ai/cb"] },
    "203.0.113.9",
  );
  if (reg.kind !== "registered") throw new Error("not registered");
  const auth = await authorize(deps)(
    {
      responseType: "code",
      clientId: reg.clientId,
      redirectUri: "https://claude.ai/cb",
      codeChallenge: CHALLENGE,
      codeChallengeMethod: "S256",
      state: "s1",
      scope: null,
      resource: MCP,
    },
    MCP,
    ISS,
  );
  if (auth.kind !== "consent") throw new Error(`not consent: ${auth.kind}`);
  return { deps, mem, clientId: reg.clientId, requestId: auth.requestId };
}

const codeIn = (to: string) => /[?&]code=([^&]+)/.exec(to)?.[1] ?? "";

describe("PKCE and redirects", () => {
  it("turns a SHA-256 into the RFC 7636 challenge", () => {
    expect(hexToBase64Url("13d31e961a1ad8ec2f16b10c4c982e0876a878ad6df144566ee1894acb70f9c3")).toBe(
      CHALLENGE,
    );
    expect(hexToBase64Url("66")).toBe("Zg");
    expect(hexToBase64Url("666f")).toBe("Zm8");
    expect(hexToBase64Url("666f6f")).toBe("Zm9v");
  });

  it("adds parameters, keeping the redirect's own", () => {
    expect(withParams("https://a.b/cb", { code: "x y", state: null })).toBe(
      "https://a.b/cb?code=x%20y",
    );
    expect(withParams("https://a.b/cb?t=1", { code: "z" })).toBe("https://a.b/cb?t=1&code=z");
  });
});

describe("connecting an agent", () => {
  it("shows the consent screen, approves, and swaps the code for tokens once", async () => {
    const { deps, clientId, requestId } = await connected();
    const view = await consentView(deps)(OWNER, requestId);
    expect(view).toMatchObject({
      clientName: "Claude",
      redirectHost: "claude.ai",
      loopback: false,
    });

    const ok = await approveConsent(deps)(
      OWNER,
      requestId,
      { workspaceId: WS, budgetMinor: 10_000n, capMinor: 5_000n },
      ISS,
    );
    if (ok.kind !== "redirect") throw new Error("no redirect");
    expect(ok.to).toMatch(
      /^https:\/\/claude\.ai\/cb\?code=ase_cd_[A-Za-z0-9]{40}&iss=https%3A%2F%2Fase\.test&state=s1$/,
    );

    const t = token(deps);
    const form = {
      grant_type: "authorization_code",
      client_id: clientId,
      code: codeIn(ok.to),
      code_verifier: VERIFIER,
      redirect_uri: "https://claude.ai/cb",
      resource: MCP,
    };
    const first = await t(form, MCP);
    expect(first).toMatchObject({
      kind: "issued",
      expiresIn: 3600,
      scope: "payments:create receipts:read",
    });
    expect(await t(form, MCP)).toMatchObject({ kind: "error", error: "invalid_grant" });
  });

  it("refuses a wrong verifier, another redirect and another resource", async () => {
    const { deps, clientId, requestId } = await connected();
    const ok = await approveConsent(deps)(
      OWNER,
      requestId,
      { workspaceId: WS, budgetMinor: 10_000n, capMinor: 5_000n },
      ISS,
    );
    if (ok.kind !== "redirect") throw new Error("no redirect");
    const t = token(deps);
    const base = {
      grant_type: "authorization_code",
      client_id: clientId,
      code: codeIn(ok.to),
      code_verifier: VERIFIER,
      redirect_uri: "https://claude.ai/cb",
    };
    expect(await t({ ...base, code_verifier: "x".repeat(43) }, MCP)).toMatchObject({
      error: "invalid_grant",
    });
    expect(await t({ ...base, redirect_uri: "https://claude.ai/other" }, MCP)).toMatchObject({
      error: "invalid_grant",
    });
    expect(await t({ ...base, resource: "https://other/mcp" }, MCP)).toMatchObject({
      error: "invalid_target",
    });
    expect(await t({ ...base, client_id: "nope" }, MCP)).toMatchObject({
      error: "invalid_client",
      status: 401,
    });
    expect(await t({ ...base, grant_type: "password" }, MCP)).toMatchObject({
      error: "unsupported_grant_type",
    });
    // None of those used the code up.
    expect(await t(base, MCP)).toMatchObject({ kind: "issued" });
  });

  it("rotates refresh tokens and ends the connection on a reuse", async () => {
    const { deps, clientId, requestId, mem } = await connected();
    const ok = await approveConsent(deps)(
      OWNER,
      requestId,
      { workspaceId: WS, budgetMinor: 10_000n, capMinor: 5_000n },
      ISS,
    );
    if (ok.kind !== "redirect") throw new Error("no redirect");
    const t = token(deps);
    const first = await t(
      {
        grant_type: "authorization_code",
        client_id: clientId,
        code: codeIn(ok.to),
        code_verifier: VERIFIER,
        redirect_uri: "https://claude.ai/cb",
      },
      MCP,
    );
    if (first.kind !== "issued") throw new Error("not issued");
    const refresh = {
      grant_type: "refresh_token",
      client_id: clientId,
      refresh_token: first.refreshToken,
    };
    expect(await t(refresh, MCP)).toMatchObject({ kind: "issued" });
    expect(await t(refresh, MCP)).toMatchObject({ kind: "error", error: "invalid_grant" });
    expect(mem.revoked.size).toBe(1);
  });

  it("checks limits before asking the store, and words its refusals", async () => {
    const { deps, requestId } = await connected();
    expect(
      await approveConsent(deps)(
        OWNER,
        requestId,
        { workspaceId: WS, budgetMinor: 100n, capMinor: 500n },
        ISS,
      ),
    ).toMatchObject({ kind: "refused" });
    expect(
      await approveConsent(deps)(
        "33333333-3333-4333-8333-333333333333",
        requestId,
        { workspaceId: WS, budgetMinor: 10_000n, capMinor: 5_000n },
        ISS,
      ),
    ).toEqual({
      kind: "refused",
      message: "Only an owner of that workspace can connect an agent.",
    });
  });

  it("sends a denial back with the state", async () => {
    const { deps, requestId } = await connected();
    const out = await denyConsent(deps)(OWNER, requestId, ISS);
    expect(out).toEqual({
      kind: "redirect",
      to: "https://claude.ai/cb?error=access_denied&error_description=The%20person%20said%20no.&iss=https%3A%2F%2Fase.test&state=s1",
    });
    expect(await denyConsent(deps)(OWNER, requestId, ISS)).toEqual({ kind: "not_found" });
  });

  it("sends request problems to the client once its redirect is known", async () => {
    const { deps, clientId } = await connected();
    const out = await authorize(deps)(
      {
        responseType: "code",
        clientId,
        redirectUri: "https://claude.ai/cb",
        codeChallenge: CHALLENGE,
        codeChallengeMethod: "plain",
        state: "s",
        scope: null,
        resource: MCP,
      },
      MCP,
      ISS,
    );
    expect(out.kind).toBe("redirect");
    expect(out.kind === "redirect" && out.to).toContain("error=invalid_request");
  });
});
