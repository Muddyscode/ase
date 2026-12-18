/** Reading a JSON body against a contract, for the person routes (ADR 0018). */
import type { Context, Env, Input } from "hono";
import { fail } from "../http.js";

/** Bodies here are small settings and answers, never files. */
export const MAX_BODY = 16_384;

/** What the routes need of a zod schema, without depending on zod here. */
export interface Schema<T> {
  safeParse(
    input: unknown,
  ):
    | { success: true; data: T }
    | { success: false; error: { issues: readonly { path: PropertyKey[]; message: string }[] } };
}

export type Parsed<T> = { ok: true; value: T } | { ok: false; response: Response };

export async function readBody<T, E extends Env, P extends string, I extends Input>(
  c: Context<E, P, I>,
  schema: Schema<T>,
): Promise<Parsed<T>> {
  const type = c.req.header("content-type") ?? "";
  if (!/^application\/json\b/i.test(type)) {
    return {
      ok: false,
      response: fail(c, 415, "unsupported_media_type", "Send the body as application/json."),
    };
  }
  const text = await c.req.text();
  if (text.length > MAX_BODY) {
    return { ok: false, response: fail(c, 413, "payload_too_large", "The body is too large.") };
  }
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    return {
      ok: false,
      response: fail(c, 400, "validation_failed", "The body is not valid JSON."),
    };
  }
  const parsed = schema.safeParse(json);
  if (!parsed.success) {
    return {
      ok: false,
      response: fail(
        c,
        400,
        "validation_failed",
        "The request does not match the schema.",
        parsed.error.issues.map((i) => ({
          path: i.path.map(String).join("."),
          message: i.message,
        })),
      ),
    };
  }
  return { ok: true, value: parsed.data };
}
