/** Who is asking: an agent key as 'Authorization: Bearer <key>'. Every failure gives the same answer. */
import type { AuthenticatedAgent } from "@ase/application";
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
