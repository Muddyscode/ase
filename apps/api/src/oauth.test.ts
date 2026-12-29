/**
 * Agents connect with OAuth (ADR 0019 (a), unit 60) against a real schema
 * (PGlite, every migration, as ase_app): discovery, registration, the
 * consent screen's calls, the token endpoint, and the MCP endpoint with the
 * token that comes out.
 */
import { createHash, randomBytes } from "node:crypto";
import type { Clock } from "@ase/application";
import { supabaseTokenVerifier, systemTimer } from "@ase/adapters";
import { v1 } from "@ase/contracts";
import { freshDatabase, seedWorkspace, type SeededWorkspace } from "@ase/db/test-support";
import { instant } from "@ase/domain";
import { workerDeps } from "@ase/worker/wiring";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import type { PGlite } from "@electric-sql/pglite";
import type { Hono } from "hono";
import { SignJWT, createLocalJWKSet, exportJWK, generateKeyPair } from "jose";
import { beforeAll, describe, expect, it } from "vitest";
import { createApp } from "./create-app.js";
import { buildDeps } from "./deps.js";
import { fakeChecker } from "./test-support/fake-checker.js";
import { pgliteDatabase } from "./test-support/pglite-database.js";

const PROJECT = "https://abcdefghijklmnopqrst.supabase.co";
const BASE = "https://api.ase.test";
const SITE = "https://app.ase.test";
const MCP = `${BASE}/mcp`;
const REDIRECT = "https://claude.ai/api/mcp/auth_callback";
const clock: Clock = { now: () => instant(Date.now()) };

let db: PGlite;
let app: Hono;
let sandbox: SeededWorkspace;
let live: SeededWorkspace;
let sign: (sub: string) => Promise<string>;

const b64url = (b: Buffer) => b.toString("base64url");
const pkce = () => {
  const verifier = b64url(randomBytes(32));
  return { verifier, challenge: b64url(createHash("sha256").update(verifier).digest()) };
};

const req = (path: string, init: RequestInit = {}) => app.request(`${BASE}${path}`, init);
const asPerson = async (user: string, path: string, body?: unknown) =>
  req(path, {
    method: body === undefined ? "GET" : "POST",
    headers: {
      authorization: `Bearer ${await sign(user)}`,
      ...(body === undefined ? {} : { "content-type": "application/json" }),
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
const tokenCall = (form: Record<string, string>) =>
  req("/oauth/token", {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams(form).toString(),
  });

async function register(): Promise<string> {
  const res = await req("/oauth/register", {
    method: "POST",
    headers: { "content-type": "application/json", "x-forwarded-for": "198.51.100.7" },
    body: JSON.stringify({ client_name: "Claude", redirect_uris: [REDIRECT] }),
  });
  expect(res.status).toBe(201);
  return ((await res.json()) as { client_id: string }).client_id;
}

/** Up to the consent screen: the request id it was sent with. */
async function authorizeFor(clientId: string, challenge: string): Promise<string> {
  const q = new URLSearchParams({
    response_type: "code",
    client_id: clientId,
    redirect_uri: REDIRECT,
    code_challenge: challenge,
    code_challenge_method: "S256",
    state: "st-1",
    resource: MCP,
  });
  const res = await req(`/oauth/authorize?${q.toString()}`);
  expect(res.status).toBe(302);
  const to = new URL(res.headers.get("location") ?? "");
  expect(`${to.origin}${to.pathname}`).toBe(`${SITE}/oauth/consent`);
  return to.searchParams.get("request") ?? "";
}

async function connect(): Promise<{ clientId: string; access: string; refresh: string }> {
  const clientId = await register();
  const { verifier, challenge } = pkce();
  const requestId = await authorizeFor(clientId, challenge);
  const res = await asPerson(sandbox.ownerId, `/v1/oauth/requests/${requestId}/approve`, {
    workspaceId: sandbox.workspaceId,
    monthlyBudget: { minor: "20000", currency: "USD" },
    paymentCap: { minor: "5000", currency: "USD" },
  });
  expect(res.status).toBe(200);
  const back = new URL(v1.oauthRedirectResponse.parse(await res.json()).redirectTo);
  const t = await tokenCall({
    grant_type: "authorization_code",
    client_id: clientId,
    code: back.searchParams.get("code") ?? "",
    code_verifier: verifier,
    redirect_uri: REDIRECT,
    resource: MCP,
  });
  expect(t.status).toBe(200);
  const json = (await t.json()) as { access_token: string; refresh_token: string };
  return { clientId, access: json.access_token, refresh: json.refresh_token };
}

beforeAll(async () => {
  db = await freshDatabase();
  sandbox = await seedWorkspace(db, "Sandbox: Ada");
  live = await seedWorkspace(db, "Live Ltd");
  await db.query(
    `update workspaces set kind = 'sandbox', sandbox_status = 'active', daily_intent_limit = 50
     where id = $1`,
    [sandbox.workspaceId],
  );
  const keys = await generateKeyPair("ES256", { extractable: true });
  const jwk = { ...(await exportJWK(keys.publicKey)), kid: "t1", alg: "ES256" };
  sign = (sub) => {
    const nowS = Math.floor(Date.now() / 1000);
    return new SignJWT({ role: "authenticated" })
      .setProtectedHeader({ alg: "ES256", kid: "t1" })
      .setSubject(sub)
      .setIssuer(`${PROJECT}/auth/v1`)
      .setAudience("authenticated")
      .setIssuedAt(nowS - 60)
      .setExpirationTime(nowS + 600)
      .sign(keys.privateKey);
  };
  const tokens = supabaseTokenVerifier({
    projectUrl: PROJECT,
    keys: createLocalJWKSet({ keys: [jwk] }),
  });
  const pg = pgliteDatabase(db);
  const wired = workerDeps(pg, systemTimer, clock, {});
  app = createApp(
    buildDeps(pg, {
      clock,
      checker: fakeChecker(),
      tokens,
      execution: wired,
      receipts: wired.verify,
      env: { WEB_APP_URL: SITE },
    }),
  );
});

describe("discovery", () => {
  it("names the authorization server from the resource, and its endpoints", async () => {
    const res = await req("/.well-known/oauth-protected-resource/mcp");
    expect(await res.json()).toMatchObject({ resource: MCP, authorization_servers: [BASE] });
    const meta = (await (await req("/.well-known/oauth-authorization-server")).json()) as Record<
      string,
      unknown
    >;
    expect(meta).toMatchObject({
      issuer: BASE,
      authorization_endpoint: `${BASE}/oauth/authorize`,
      token_endpoint: `${BASE}/oauth/token`,
      registration_endpoint: `${BASE}/oauth/register`,
      code_challenge_methods_supported: ["S256"],
      token_endpoint_auth_methods_supported: ["none"],
    });
  });

  it("names https addresses behind a proxy that ends TLS", async () => {
    const headers = { "x-forwarded-proto": "https" };
    const inside = BASE.replace("https:", "http:");
    const resource = await app.request(`${inside}/.well-known/oauth-protected-resource/mcp`, {
      headers,
    });
    expect(await resource.json()).toMatchObject({ resource: MCP, authorization_servers: [BASE] });
    const meta = await app.request(`${inside}/.well-known/oauth-authorization-server`, { headers });
    expect(await meta.json()).toMatchObject({
      issuer: BASE,
      token_endpoint: `${BASE}/oauth/token`,
    });
    // The header never lowers https to http.
    const lowered = await req("/.well-known/oauth-authorization-server", {
      headers: { "x-forwarded-proto": "http" },
    });
    expect(await lowered.json()).toMatchObject({ issuer: BASE });
  });

  it("points a client with no token at the metadata", async () => {
    const res = await req("/mcp", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "ping" }),
    });
    expect(res.status).toBe(401);
    expect(res.headers.get("www-authenticate")).toBe(
      `Bearer resource_metadata="${BASE}/.well-known/oauth-protected-resource/mcp"`,
    );
  });
});

describe("registering", () => {
  it("refuses a redirect that is neither https nor this computer", async () => {
    const res = await req("/oauth/register", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ redirect_uris: ["http://evil.example/cb"] }),
    });
    expect(res.status).toBe(400);
    expect(await res.json()).toMatchObject({ error: "invalid_redirect_uri" });
  });
});

describe("the consent screen's calls", () => {
  it("shows the app, where it returns, and only the owner's workspaces", async () => {
    const clientId = await register();
    const requestId = await authorizeFor(clientId, pkce().challenge);
    const res = await asPerson(sandbox.ownerId, `/v1/oauth/requests/${requestId}`);
    expect(res.status).toBe(200);
    const view = v1.oauthConsentResponse.parse(await res.json());
    expect(view).toMatchObject({
      clientName: "Claude",
      redirectHost: "claude.ai",
      loopback: false,
      scopes: ["payments:create", "receipts:read"],
      workspaces: [{ id: sandbox.workspaceId, usable: true }],
      defaults: { monthlyBudget: { minor: "10000", currency: "USD" } },
    });
    expect((await req(`/v1/oauth/requests/${requestId}`)).status).toBe(401);
  });

  it("refuses a live workspace and someone who isn't its owner", async () => {
    const clientId = await register();
    const requestId = await authorizeFor(clientId, pkce().challenge);
    const body = (ws: SeededWorkspace) => ({
      workspaceId: ws.workspaceId,
      monthlyBudget: { minor: "10000", currency: "USD" },
      paymentCap: { minor: "5000", currency: "USD" },
    });
    expect(
      (await asPerson(live.ownerId, `/v1/oauth/requests/${requestId}/approve`, body(live))).status,
    ).toBe(409);
    expect(
      (await asPerson(sandbox.approverId, `/v1/oauth/requests/${requestId}/approve`, body(sandbox)))
        .status,
    ).toBe(409);
  });

  it("sends a denial back to the app with its state", async () => {
    const clientId = await register();
    const requestId = await authorizeFor(clientId, pkce().challenge);
    const res = await asPerson(sandbox.ownerId, `/v1/oauth/requests/${requestId}/deny`, {});
    const back = new URL(v1.oauthRedirectResponse.parse(await res.json()).redirectTo);
    expect(back.searchParams.get("error")).toBe("access_denied");
    expect(back.searchParams.get("state")).toBe("st-1");
    expect(back.searchParams.get("iss")).toBe(BASE);
  });
});

describe("tokens", () => {
  it("let the connected agent use the MCP tools, inside the limits it was given", async () => {
    const { access } = await connect();
    const client = new Client({ name: "oauth-e2e", version: "0" });
    await client.connect(
      new StreamableHTTPClientTransport(new URL(MCP), {
        requestInit: { headers: { authorization: `Bearer ${access}` } },
        fetch: async (url, init) => await app.request(String(url), init),
      }),
    );
    const r = await client.callTool({ name: "check_budget", arguments: {} });
    const text = (r.content as { text: string }[]).map((c) => c.text).join("\n");
    expect(r.isError).not.toBe(true);
    expect(text).toContain("Budget $200.00");
    await client.close();
  });

  it("rotate on refresh, and a reused refresh token ends the connection", async () => {
    const { clientId, access, refresh } = await connect();
    const first = await tokenCall({
      grant_type: "refresh_token",
      client_id: clientId,
      refresh_token: refresh,
    });
    expect(first.status).toBe(200);
    const again = await tokenCall({
      grant_type: "refresh_token",
      client_id: clientId,
      refresh_token: refresh,
    });
    expect(again.status).toBe(400);
    expect(await again.json()).toMatchObject({ error: "invalid_grant" });
    // The connection ended: even the newest access token no longer signs in.
    const newest = ((await first.json()) as { access_token: string }).access_token;
    for (const t of [access, newest]) {
      const res = await req("/v1/budget", { headers: { authorization: `Bearer ${t}` } });
      expect(res.status).toBe(401);
      // The MCP endpoint says so too, so the client knows to sign in again.
      const mcp = await req("/mcp", {
        method: "POST",
        headers: { "content-type": "application/json", authorization: `Bearer ${t}` },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "ping" }),
      });
      expect(mcp.status).toBe(401);
      expect(mcp.headers.get("www-authenticate")).toBe(
        `Bearer error="invalid_token", resource_metadata="${BASE}/.well-known/oauth-protected-resource/mcp"`,
      );
    }
  });

  it("refuse a code with the wrong verifier", async () => {
    const clientId = await register();
    const { challenge } = pkce();
    const requestId = await authorizeFor(clientId, challenge);
    const res = await asPerson(sandbox.ownerId, `/v1/oauth/requests/${requestId}/approve`, {
      workspaceId: sandbox.workspaceId,
      monthlyBudget: { minor: "10000", currency: "USD" },
      paymentCap: { minor: "5000", currency: "USD" },
    });
    const back = new URL(v1.oauthRedirectResponse.parse(await res.json()).redirectTo);
    const t = await tokenCall({
      grant_type: "authorization_code",
      client_id: clientId,
      code: back.searchParams.get("code") ?? "",
      code_verifier: pkce().verifier,
      redirect_uri: REDIRECT,
    });
    expect(t.status).toBe(400);
    expect(await t.json()).toMatchObject({ error: "invalid_grant" });
  });
});
