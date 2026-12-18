/** Who is asking: an agent key as 'Authorization: Bearer <key>'. Every failure gives the same answer. */
import {
  keyHasScope,
  type Identity,
  type KeyScope,
  type KeyedAgent,
  type Member,
} from "@ase/application";
import { v1 } from "@ase/contracts";
import { WorkspaceId } from "@ase/domain";
import type { MiddlewareHandler } from "hono";
import type { ApiDeps } from "./deps.js";
import { fail } from "./http.js";

const WORKSPACE_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export type AgentEnv = { Variables: { agent: KeyedAgent } };

/**
 * Whether the request carries an agent key rather than a person's sign-in
 * token. Agent keys always start with "ase_" (ADR 0006); sign-in tokens are
 * JWTs. Used only to send GET /v1/payees to the right route.
 */
export function bearsAgentKey(header: string | undefined): boolean {
  return /^bearer +ase_\S+$/i.test(header ?? "");
}

export function agentAuth(
  deps: Pick<ApiDeps, "authenticate" | "keyRate"> & {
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
    // Requests a minute, per key (ADR 0018, 4.1): every route an agent
    // calls counts, after sign-in so an unknown key costs no write.
    const rate = (await deps.keyRate?.(agent.key)) ?? { allowed: true };
    if (!rate.allowed) {
      c.header("Retry-After", String(rate.retryAfterSeconds));
      return fail(
        c,
        429,
        "rate_limited",
        `This API key may make ${rate.limit} requests a minute. Try again after the minute ends.`,
        { limit: rate.limit },
      );
    }
    return next();
  };
}

/**
 * After agentAuth: the key must hold this scope (ADR 0018, 4.1). Keys made
 * before migration 0027 were copied with all three scopes, so none of them
 * loses access.
 */
export function requireScope(scope: KeyScope): MiddlewareHandler<AgentEnv> {
  return async (c, next) => {
    if (!keyHasScope(c.get("agent"), scope)) {
      return fail(c, 403, "forbidden", `This key does not have the ${scope} scope.`);
    }
    return next();
  };
}

export type MemberEnv = { Variables: { member: Member } };

/**
 * Who is asking: a person's sign-in token as 'Authorization: Bearer <token>'
 * (ADR 0013, 2.2). The workspace is the one named in the X-Workspace header
 * (ADR 0018, Q3 a), checked against the person's member rows; with no
 * header, the person's only workspace. Never trusted from the body.
 */
export function memberAuth(deps: Pick<ApiDeps, "member">): MiddlewareHandler<MemberEnv> {
  return async (c, next) => {
    c.header("Cache-Control", "no-store");
    const header = c.req.header("authorization") ?? "";
    const match = /^bearer +(\S+)$/i.exec(header);
    const named = c.req.header(v1.WORKSPACE_HEADER)?.trim() ?? "";
    if (named !== "" && !WORKSPACE_ID.test(named)) {
      return fail(c, 400, "validation_failed", `${v1.WORKSPACE_HEADER} must be a workspace id.`);
    }
    const out = await deps.member.authenticate(
      match === null ? null : (match[1] as string),
      named === "" ? null : WorkspaceId(named.toLowerCase()),
    );
    switch (out.kind) {
      case "ok":
        c.set("member", out.member);
        return next();
      case "unauthenticated":
        return fail(c, 401, "unauthorized", "Sign in again: the session is missing or expired.");
      case "not_a_member":
        return fail(c, 403, "forbidden", "This account is not a member of any workspace.");
      case "not_in_workspace":
        return fail(c, 403, "forbidden", "This account is not a member of that workspace.");
      case "ambiguous":
        return fail(
          c,
          400,
          "validation_failed",
          `This account is in more than one workspace: name one in the ${v1.WORKSPACE_HEADER} header.`,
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
