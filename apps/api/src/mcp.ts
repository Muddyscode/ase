/**
 * The remote MCP endpoint (ADR 0019, step 1): the same six tools as the
 * stdio server, at POST /mcp, for clients that connect over the internet,
 * such as Claude's custom connectors.
 *
 * An agent signs in with its key, or with an OAuth access token (ADR 0019,
 * step 2), as a Bearer token. Without one, the 401 names the resource
 * metadata, so an MCP client can find the authorization server.
 *
 * Stateless: every request builds its own server and transport, so nothing
 * is kept between calls and any function instance can answer. The tools
 * call this same app in process, through every /v1 rule, limit and log; the
 * endpoint never touches the database itself.
 */
import { createAseMcpServer } from "@ase/mcp";
import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import { ACCESS_TOKEN_PATTERN } from "@ase/application";
import type { Hono } from "hono";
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

export function mountMcp(app: Hono, options: McpOptions = {}): void {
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
      // RFC 9728, 5.1: where to find out how to get a token.
      const metadata = `${issuerOf(c)}/.well-known/oauth-protected-resource/mcp`;
      c.header("WWW-Authenticate", `Bearer resource_metadata="${metadata}"`);
      return fail(
        c,
        401,
        "unauthorized",
        "Connect with OAuth, or send an agent key as a Bearer token.",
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
