/** Who is asking: an agent key as 'Authorization: Bearer <key>'. Every failure gives the same answer. */
import type { AuthenticatedAgent, Member } from "@ase/application";
import type { MiddlewareHandler } from "hono";
import type { ApiDeps } from "./deps.js";
import { fail } from "./http.js";

export type AgentEnv = { Variables: { agent: AuthenticatedAgent } };

export function agentAuth(deps: Pick<ApiDeps, "authenticate">): MiddlewareHandler<AgentEnv> {
  return async (c, next) => {
    const header = c.req.header("authorization") ?? "";
    // The scheme name is case-insensitive (RFC 9110, 11.1); the key is not.
    const match = /^bearer +(\S+)$/i.exec(header);
    const agent = await deps.authenticate(match === null ? null : (match[1] as string));
    if (agent === null) {
      return fail(
        c,
        401,
        "unauthorized",
        "Send a valid agent key as 'Authorization: Bearer <key>'.",
      );
    }
    c.set("agent", agent);
    return next();
  };
}

export type MemberEnv = { Variables: { member: Member } };

/**
 * Who is asking: a person's sign-in token as 'Authorization: Bearer <token>'
 * (ADR 0013, 2.2). The workspace comes from their member row, never from
 * the request.
 */
export function memberAuth(deps: Pick<ApiDeps, "member">): MiddlewareHandler<MemberEnv> {
  return async (c, next) => {
    c.header("Cache-Control", "no-store");
    const header = c.req.header("authorization") ?? "";
    const match = /^bearer +(\S+)$/i.exec(header);
    const out = await deps.member.authenticate(match === null ? null : (match[1] as string));
    switch (out.kind) {
      case "ok":
        c.set("member", out.member);
        return next();
      case "unauthenticated":
        return fail(c, 401, "unauthorized", "Sign in again: the session is missing or expired.");
      case "not_a_member":
        return fail(c, 403, "forbidden", "This account is not a member of any workspace.");
      case "ambiguous":
        return fail(
          c,
          403,
          "forbidden",
          "This account belongs to more than one workspace, which is not supported yet.",
        );
    }
  };
}
