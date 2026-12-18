/**
 * The API request log (ADR 0018, section 5; migration 0030).
 *
 * After every /v1 answer, one line: time, workspace, which key or "person",
 * method, path without its query string, status, error code and duration.
 * No bodies, no IP addresses, no amounts. The console shows it to operators
 * for 30 days, then the worker prunes it.
 *
 * The line is written before the answer goes back, because a serverless
 * function may stop the moment it has answered. It costs one small insert.
 * A failed write never changes the answer.
 */
import {
  KEY_PATTERN,
  storedPrefix,
  type ApiRequestEntry,
  type Identity,
  type KeyedAgent,
  type Member,
  type RequestLog,
} from "@ase/application";
import type { MiddlewareHandler } from "hono";

const METHODS = new Set(["GET", "POST", "PUT", "PATCH", "DELETE"]);
const PATH = /^\/[!-~]{0,299}$/;
const ERROR_CODE = /^[a-z_]{1,64}$/;

/** Whatever the routes below set: only one of these, or none. */
type SeenEnv = {
  Variables: {
    agent?: KeyedAgent;
    member?: Member;
    identity?: Identity;
    /** Set once a console session is open (unit 28). */
    operatorId?: string;
  };
};

/** Who asked, as the log's caller column allows. */
export function callerOf(
  vars: SeenEnv["Variables"],
  authorization: string | undefined,
  path: string,
): { caller: string; workspaceId: ApiRequestEntry["workspaceId"] } {
  if (vars.agent !== undefined) {
    const key = /^bearer +(\S+)$/i.exec(authorization ?? "")?.[1] ?? "";
    const twelve = KEY_PATTERN.exec(key)?.[1];
    return {
      caller: twelve === undefined ? "anonymous" : storedPrefix(twelve),
      workspaceId: vars.agent.workspaceId,
    };
  }
  if (vars.member !== undefined) return { caller: "person", workspaceId: vars.member.workspaceId };
  if (vars.operatorId !== undefined) return { caller: "operator", workspaceId: null };
  if (vars.identity !== undefined) {
    return {
      caller: path === "/v1/admin" || path.startsWith("/v1/admin/") ? "operator" : "person",
      workspaceId: null,
    };
  }
  return { caller: "anonymous", workspaceId: null };
}

/** The error code from our one error shape, if the answer is an error. */
async function errorCodeOf(res: Response): Promise<string | null> {
  if (res.status < 400) return null;
  if (!(res.headers.get("content-type") ?? "").includes("application/json")) return null;
  try {
    const body = (await res.clone().json()) as { error?: { code?: unknown } };
    const code = body.error?.code;
    return typeof code === "string" && ERROR_CODE.test(code) ? code : null;
  } catch {
    return null;
  }
}

export function requestLogger(
  log: RequestLog | undefined,
  now: () => number = () => performance.now(),
): MiddlewareHandler<SeenEnv> {
  return async (c, next) => {
    const started = now();
    await next();
    if (log === undefined || !METHODS.has(c.req.method)) return;
    // The URL's own path is already percent-encoded ASCII, with no query.
    const path = new URL(c.req.url).pathname;
    if (!PATH.test(path)) return;
    const { caller, workspaceId } = callerOf(c.var, c.req.header("authorization"), path);
    const entry: ApiRequestEntry = {
      workspaceId,
      caller,
      method: c.req.method as ApiRequestEntry["method"],
      path,
      status: c.res.status,
      errorCode: await errorCodeOf(c.res),
      durationMs: Math.min(600_000, Math.max(0, Math.round(now() - started))),
    };
    try {
      await log.write(entry);
    } catch (error) {
      console.error(JSON.stringify({ event: "request_log_failed", error: String(error) }));
    }
  };
}
