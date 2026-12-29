/**
 * Agents connect with OAuth (ADR 0019 (a); unit 60's rules). The endpoints
 * an MCP client finds and calls, at the API's root as the MCP specification
 * expects:
 *
 *   GET  /.well-known/oauth-protected-resource[/mcp]   RFC 9728
 *   GET  /.well-known/oauth-authorization-server       RFC 8414
 *   POST /oauth/register                               RFC 7591, public clients only
 *   GET  /oauth/authorize                              sends the person to the consent screen
 *   POST /oauth/token                                  codes and refresh tokens, with PKCE
 *
 * The consent screen's own calls are under /v1/oauth (oauthConsentRoutes),
 * signed in as the person.
 */
import { DEFAULT_MONTHLY_BUDGET_MINOR, DEFAULT_PAYMENT_CAP_MINOR, OAUTH_SCOPES } from "@ase/domain";
import { v1 } from "@ase/contracts";
import { Hono, type Context } from "hono";
import { personAuth, type PersonEnv } from "./auth.js";
import type { ApiDeps } from "./deps.js";
import { fail } from "./http.js";

/** Registration and token bodies are small; this stops a flood. */
const MAX_BODY = 16 * 1024;

/**
 * This server's address, as clients reached it. Vercel ends TLS in front of
 * the function, so the request's own URL says http; x-forwarded-proto says
 * what the client used. It only ever raises http to https, never the other
 * way, so a forged header can't weaken the address.
 */
export const issuerOf = (c: Context): string => {
  const url = new URL(c.req.url);
  const proto = c.req.header("x-forwarded-proto")?.split(",")[0]?.trim().toLowerCase();
  if (proto === "https") url.protocol = "https:";
  return url.origin;
};
export const resourceOf = (c: Context): string => `${issuerOf(c)}/mcp`;

/** Browser-based MCP clients read these too. No cookies are used, so any origin may. */
function cors(c: Context): void {
  c.header("Access-Control-Allow-Origin", "*");
  c.header("Access-Control-Allow-Headers", "Authorization, Content-Type, Mcp-Protocol-Version");
  c.header("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
  c.header("Access-Control-Expose-Headers", "WWW-Authenticate");
}

const oauthError = (
  c: Context,
  status: 400 | 401 | 413 | 429,
  error: string,
  description: string,
) => {
  c.header("Cache-Control", "no-store");
  return c.json({ error, error_description: description }, status);
};

/** The address that sent the request, for the registration limit only. */
function fromAddress(c: Context): string {
  const forwarded = c.req.header("x-forwarded-for")?.split(",")[0]?.trim();
  return forwarded ?? c.req.header("x-real-ip") ?? "unknown";
}

async function smallBody(c: Context): Promise<string | null> {
  if (Number(c.req.header("content-length") ?? "0") > MAX_BODY) return null;
  const raw = await c.req.raw.text();
  return raw.length > MAX_BODY ? null : raw;
}

export function mountOAuth(app: Hono, deps: ApiDeps): void {
  for (const path of [
    "/.well-known/oauth-protected-resource",
    "/.well-known/oauth-protected-resource/mcp",
    "/.well-known/oauth-authorization-server",
    "/oauth/register",
    "/oauth/token",
    "/mcp",
  ]) {
    app.options(path, (c) => {
      cors(c);
      return c.body(null, 204);
    });
  }

  const resourceMetadata = (c: Context) => {
    cors(c);
    return c.json({
      resource: resourceOf(c),
      authorization_servers: [issuerOf(c)],
      scopes_supported: [...OAUTH_SCOPES],
      bearer_methods_supported: ["header"],
      resource_name: "Àṣẹ",
    });
  };
  app.get("/.well-known/oauth-protected-resource", resourceMetadata);
  app.get("/.well-known/oauth-protected-resource/mcp", resourceMetadata);

  app.get("/.well-known/oauth-authorization-server", (c) => {
    cors(c);
    const issuer = issuerOf(c);
    return c.json({
      issuer,
      authorization_endpoint: `${issuer}/oauth/authorize`,
      token_endpoint: `${issuer}/oauth/token`,
      registration_endpoint: `${issuer}/oauth/register`,
      scopes_supported: [...OAUTH_SCOPES],
      response_types_supported: ["code"],
      grant_types_supported: ["authorization_code", "refresh_token"],
      code_challenge_methods_supported: ["S256"],
      token_endpoint_auth_methods_supported: ["none"],
      authorization_response_iss_parameter_supported: true,
    });
  });

  app.post("/oauth/register", async (c) => {
    cors(c);
    const raw = await smallBody(c);
    if (raw === null) return oauthError(c, 413, "invalid_client_metadata", "That is too big.");
    let body: unknown;
    try {
      body = JSON.parse(raw);
    } catch {
      return oauthError(c, 400, "invalid_client_metadata", "Send JSON.");
    }
    if (typeof body !== "object" || body === null || Array.isArray(body)) {
      return oauthError(c, 400, "invalid_client_metadata", "Send a JSON object.");
    }
    const out = await deps.oauth.register(body as Record<string, unknown>, fromAddress(c));
    switch (out.kind) {
      case "invalid":
        return oauthError(c, 400, out.error, out.description);
      case "limited":
        c.header("Retry-After", "3600");
        return oauthError(c, 429, "invalid_client_metadata", "Too many registrations. Try later.");
      case "registered":
        c.header("Cache-Control", "no-store");
        return c.json(
          {
            client_id: out.clientId,
            client_id_issued_at: Math.floor(Date.now() / 1000),
            client_name: out.name,
            redirect_uris: out.redirectUris,
            token_endpoint_auth_method: "none",
            grant_types: ["authorization_code", "refresh_token"],
            response_types: ["code"],
          },
          201,
        );
    }
  });

  app.get("/oauth/authorize", async (c) => {
    const q = (name: string) => c.req.query(name) ?? null;
    const out = await deps.oauth.authorize(
      {
        responseType: q("response_type"),
        clientId: q("client_id"),
        redirectUri: q("redirect_uri"),
        codeChallenge: q("code_challenge"),
        codeChallengeMethod: q("code_challenge_method"),
        state: q("state"),
        scope: q("scope"),
        resource: q("resource"),
      },
      resourceOf(c),
      issuerOf(c),
    );
    c.header("Cache-Control", "no-store");
    c.header("Referrer-Policy", "no-referrer");
    switch (out.kind) {
      case "show":
        // Not sent to the redirect: it isn't known to be the app's (RFC 6749, 4.1.2.1).
        return c.text(`Àṣẹ can't connect this app. ${out.message}`, 400);
      case "redirect":
        return c.redirect(out.to, 302);
      case "consent":
        return c.redirect(
          `${deps.oauth.appUrl}/oauth/consent?request=${encodeURIComponent(out.requestId)}`,
          302,
        );
    }
  });

  app.post("/oauth/token", async (c) => {
    cors(c);
    const raw = await smallBody(c);
    if (raw === null) return oauthError(c, 413, "invalid_request", "That is too big.");
    const type = c.req.header("content-type") ?? "";
    if (!type.startsWith("application/x-www-form-urlencoded")) {
      return oauthError(
        c,
        400,
        "invalid_request",
        "Send the form as application/x-www-form-urlencoded.",
      );
    }
    const form: Record<string, string> = {};
    for (const [k, v] of new URLSearchParams(raw)) {
      // A parameter sent twice is refused (RFC 6749, 3.2).
      if (k in form) return oauthError(c, 400, "invalid_request", `${k} was sent twice.`);
      form[k] = v;
    }
    const out = await deps.oauth.token(form, resourceOf(c));
    if (out.kind === "error") return oauthError(c, out.status, out.error, out.description);
    c.header("Cache-Control", "no-store");
    c.header("Pragma", "no-cache");
    return c.json({
      access_token: out.accessToken,
      token_type: "Bearer",
      expires_in: out.expiresIn,
      refresh_token: out.refreshToken,
      scope: out.scope,
    });
  });
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** The consent screen's calls (screen 28), signed in as the person. */
export function oauthConsentRoutes(deps: ApiDeps): Hono<PersonEnv> {
  const app = new Hono<PersonEnv>();
  app.use("*", personAuth(deps));

  app.get("/requests/:id", async (c) => {
    const view = await deps.oauth.view(c.get("identity").userId, c.req.param("id"));
    if (view === null) {
      return fail(
        c,
        404,
        "not_found",
        "This request is not waiting any more. Start again from the app.",
      );
    }
    return c.json<v1.OAuthConsentResponse>({
      requestId: view.requestId,
      clientName: view.clientName,
      redirectHost: view.redirectHost,
      loopback: view.loopback,
      scopes: [...view.scopes],
      expiresAt: new Date(view.expiresAtMs).toISOString(),
      workspaces: view.workspaces.map((w) => ({ ...w })),
      defaults: {
        monthlyBudget: { minor: DEFAULT_MONTHLY_BUDGET_MINOR.toString(), currency: "USD" },
        paymentCap: { minor: DEFAULT_PAYMENT_CAP_MINOR.toString(), currency: "USD" },
      },
    });
  });

  app.post("/requests/:id/approve", async (c) => {
    const id = c.req.param("id");
    if (!UUID.test(id)) return fail(c, 404, "not_found", "No such request.");
    const parsed = v1.oauthApproveRequest.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) {
      return fail(
        c,
        400,
        "validation_failed",
        "Send workspaceId, monthlyBudget and paymentCap in US dollars.",
      );
    }
    const out = await deps.oauth.approve(
      c.get("identity").userId,
      id,
      {
        workspaceId: parsed.data.workspaceId,
        budgetMinor: BigInt(parsed.data.monthlyBudget.minor),
        capMinor: BigInt(parsed.data.paymentCap.minor),
      },
      issuerOf(c),
    );
    switch (out.kind) {
      case "redirect":
        return c.json<v1.OAuthRedirectResponse>({ redirectTo: out.to });
      case "not_found":
        return fail(
          c,
          404,
          "not_found",
          "This request is not waiting any more. Start again from the app.",
        );
      case "refused":
        return fail(c, 409, "conflict", out.message);
    }
  });

  app.post("/requests/:id/deny", async (c) => {
    const out = await deps.oauth.deny(c.get("identity").userId, c.req.param("id"), issuerOf(c));
    if (out.kind !== "redirect") {
      return fail(c, 404, "not_found", "This request is not waiting any more.");
    }
    return c.json<v1.OAuthRedirectResponse>({ redirectTo: out.to });
  });

  return app;
}
