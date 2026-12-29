/**
 * The remote MCP endpoint (ADR 0019, step 1): the same six tools as the
 * stdio server, at POST /mcp, for clients that connect over the internet,
 * such as Claude's custom connectors.
 *
 * An agent signs in with its key, or with an OAuth access token (ADR 0019,
 * step 2), as a Bearer token. Without one, or with one that no longer signs
 * in, the 401 names the resource metadata: that status is what tells an MCP
 * client to refresh its token or connect again.
 *
 * Stateless: every request builds its own server and transport, so nothing
 * is kept between calls and any function instance can answer. The tools
 * call this same app in process, through every /v1 rule, limit and log; the
 * endpoint never touches the database itself.
 */
import { createAseMcpServer } from "@ase/mcp";
import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import { ACCESS_TOKEN_PATTERN } from "@ase/application";
import type { Context, Hono } from "hono";
import type { ApiDeps } from "./deps.js";
import { fail } from "./http.js";
import { issuerOf } from "./oauth.js";

const KEY = /^ase_sk_[A-Za-z0-9]{12}_[A-Za-z0-9]{1,64}$/;

/** A tool call is a few hundred bytes; this leaves room and stops a flood. */
export const MCP_MAX_BODY = 64 * 1024;

export interface McpOptions {
  /** How long request_spend waits for a decision (ADR 0012, Q4). */
  readonly waitMs?: number;
  readonly pollMs?: number;
}

/** RFC 9728, 5.1: where to find out how to get a token. */
function unauthorized(c: Context, error: string | null, message: string) {
  const metadata = `resource_metadata="${issuerOf(c)}/.well-known/oauth-protected-resource/mcp"`;
  c.header("WWW-Authenticate", `Bearer ${error === null ? "" : `error="${error}", `}${metadata}`);
  return fail(c, 401, "unauthorized", message);
}

export function mountMcp(
  app: Hono,
  deps: Pick<ApiDeps, "authenticate">,
  options: McpOptions = {},
): void {
  app.all("/mcp", async (c) => {
    c.header("Access-Control-Allow-Origin", "*");
    c.header("Access-Control-Expose-Headers", "WWW-Authenticate");
    if (c.req.method !== "POST") {
      // No sessions and no server-sent stream: one request, one answer.
      c.header("Allow", "POST");
      return c.json(
        {
          error: {
            code: "validation_failed",
            message: "Send MCP messages with POST.",
            details: null,
          },
        },
        405,
      );
    }

    const bearer = /^Bearer (\S+)$/.exec(c.req.header("authorization") ?? "");
    const key = bearer?.[1];
    if (key === undefined || !(KEY.test(key) || ACCESS_TOKEN_PATTERN.test(key))) {
      return unauthorized(c, null, "Connect with OAuth, or send an agent key as a Bearer token.");
    }
    // Checked here and not only by each tool's own call: a tool's refusal is
    // a 200 with an error inside, which no client reads as "sign in again".
    if ((await deps.authenticate(key)) === null) {
      return unauthorized(
        c,
        "invalid_token",
        "This sign-in has ended or was never valid. Refresh the token or connect again.",
      );
    }

    const declared = Number(c.req.header("content-length") ?? "0");
    if (declared > MCP_MAX_BODY)
      return fail(c, 413, "payload_too_large", "That message is too big.");
    const raw = await c.req.raw.text();
    if (raw.length > MCP_MAX_BODY)
      return fail(c, 413, "payload_too_large", "That message is too big.");
    let body: unknown;
    try {
      body = JSON.parse(raw);
    } catch {
      return fail(c, 400, "validation_failed", "The body is not JSON.");
    }

    const server = createAseMcpServer({
      apiUrl: new URL(c.req.url).origin,
      agentKey: key,
      fetch: async (url, init) => await app.fetch(new Request(url, init)),
      ...(options.waitMs === undefined ? {} : { waitMs: options.waitMs }),
      ...(options.pollMs === undefined ? {} : { pollMs: options.pollMs }),
    });
    const transport = new WebStandardStreamableHTTPServerTransport({
      // No sessionIdGenerator: stateless, so no session id is ever issued.
      enableJsonResponse: true,
    });
    try {
      await server.connect(transport);
      return await transport.handleRequest(c.req.raw, { parsedBody: body });
    } finally {
      await server.close();
    }
  });
}
