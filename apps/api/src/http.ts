/** The one error shape: { error: { code, message, details } } (blueprint section 5). */
import type { ErrorCode, ErrorResponse } from "@ase/contracts";
import type { Context, Env, Input } from "hono";
import type { ContentfulStatusCode } from "hono/utils/http-status";

export function fail<E extends Env, P extends string, I extends Input>(
  c: Context<E, P, I>,
  status: ContentfulStatusCode,
  code: ErrorCode,
  message: string,
  details: unknown = null,
) {
  return c.json<ErrorResponse>({ error: { code, message, details } }, status);
}
