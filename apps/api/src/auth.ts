/** Who is asking: an agent key as 'Authorization: Bearer <key>'. Every failure gives the same answer. */
import type { AuthenticatedAgent, Identity, Member } from "@ase/application";
import type { MiddlewareHandler } from "hono";
import type { ApiDeps } from "./deps.js";
import { fail } from "./http.js";

export type AgentEnv = { Variables: { agent: AuthenticatedAgent } };

export function agentAuth(
  deps: Pick<ApiDeps, "authenticate"> & {
    readonly platform?: Pick<ApiDeps["platform"], "sandboxAccess">;
  },
): MiddlewareHandler<AgentEnv> {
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
    // Rule 13 (ADR 0015): a paused or removed sandbox's agents are refused.
    const access = (await deps.platform?.sandboxAccess(agent.workspaceId)) ?? "ok";
    if (access !== "ok") {
      return fail(
        c,
        403,
        "forbidden",
        access === "paused"
          ? "This sandbox is paused. Ask the Àṣẹ team to resume it."
          : "This sandbox was removed.",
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

export type PersonEnv = { Variables: { identity: Identity } };

/**
 * Anyone signed in, member or not (ADR 0015): the account and access
 * request routes, and the admin console, which checks the operator itself.
 */
export function personAuth(deps: Pick<ApiDeps, "platform">): MiddlewareHandler<PersonEnv> {
  return async (c, next) => {
    c.header("Cache-Control", "no-store");
    const header = c.req.header("authorization") ?? "";
    const match = /^bearer +(\S+)$/i.exec(header);
    const identity =
      match === null ? null : await deps.platform.identities.identify(match[1] as string);
    if (identity === null) {
      return fail(c, 401, "unauthorized", "Sign in again: the session is missing or expired.");
    }
    c.set("identity", identity);
    return next();
  };
}
