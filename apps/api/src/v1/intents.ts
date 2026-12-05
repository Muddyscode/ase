/**
 * POST /v1/intents and GET /v1/intents/:id (ADR 0006).
 *
 * Order of checks on POST, cheapest and least revealing first: who is
 * asking, what they sent, then the one transaction that decides.
 */
import { createHash } from "node:crypto";
import type { AuthenticatedAgent } from "@ase/application";
import { idempotencyKey, submitIntentRequest } from "@ase/contracts";
import { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import { canonicalJson } from "../canonical-json.js";
import type { ApiDeps } from "../deps.js";
import { fail } from "../http.js";
import { toWire } from "../wire.js";

export const MAX_BODY_BYTES = 16 * 1024;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

type Env = { Variables: { agent: AuthenticatedAgent } };

export function intentRoutes(deps: ApiDeps): Hono<Env> {
  const app = new Hono<Env>();

  // Who is asking. Every failure gives the same answer.
  app.use("*", async (c, next) => {
    const header = c.req.header("authorization") ?? "";
    // The scheme name is case-insensitive (RFC 9110, 11.1); the key is not.
    const match = /^bearer +(\S+)$/i.exec(header);
    const key = match === null ? null : (match[1] as string);
    const agent = await deps.authenticate(key);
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
  });

  app.post(
    "/",
    bodyLimit({
      maxSize: MAX_BODY_BYTES,
      onError: (c) =>
        fail(c, 413, "payload_too_large", `The body must be at most ${MAX_BODY_BYTES} bytes.`),
    }),
    async (c) => {
      const type = c.req.header("content-type") ?? "";
      if (!/^application\/json\s*(;|$)/i.test(type)) {
        return fail(c, 415, "unsupported_media_type", "Send the body as application/json.");
      }

      const rawKey = c.req.header("idempotency-key");
      if (rawKey === undefined) {
        return fail(
          c,
          400,
          "idempotency_key_required",
          "Send an Idempotency-Key header so a retry can never pay twice.",
        );
      }
      const key = idempotencyKey.safeParse(rawKey);
      if (!key.success) {
        return fail(
          c,
          400,
          "validation_failed",
          "Idempotency-Key must be 1 to 255 printable ASCII characters.",
          [{ path: "Idempotency-Key", message: "1 to 255 printable ASCII characters" }],
        );
      }

      let json: unknown;
      try {
        json = JSON.parse(await c.req.text());
      } catch {
        return fail(c, 400, "validation_failed", "The body is not valid JSON.");
      }
      const parsed = submitIntentRequest.safeParse(json);
      if (!parsed.success) {
        return fail(
          c,
          400,
          "validation_failed",
          "The request does not match the schema.",
          parsed.error.issues.map((i) => ({ path: i.path.join("."), message: i.message })),
        );
      }

      const body = parsed.data;
      const result = await deps.submit({
        agent: c.get("agent"),
        idempotencyKey: key.data,
        requestHash: createHash("sha256").update(canonicalJson(body), "utf8").digest("hex"),
        rail: body.rail,
        amountMinor: BigInt(body.amount.minor),
        currency: body.amount.currency,
        merchant: body.rail === "card" ? body.merchant : null,
        payeeId: body.rail === "card" ? null : body.payeeId,
        task: body.task,
        reason: body.reason,
      });

      switch (result.kind) {
        case "created":
          return c.json(toWire(result.intent), 201);
        case "replayed":
          c.header("Idempotent-Replayed", "true");
          return c.json(toWire(result.intent), 201);
        case "evaluating":
          // The first request with this key is still being decided (ADR 0007,
          // 2.6). Poll GET /v1/intents/:id, or retry this request.
          c.header("Idempotent-Replayed", "true");
          c.header("Retry-After", "1");
          return c.json(toWire(result.intent), 202);
        case "key_reused":
          return fail(
            c,
            422,
            "idempotency_key_reused",
            "This Idempotency-Key was already used with a different body. Use a new key for a new payment.",
          );
      }
    },
  );

  app.get("/:id", async (c) => {
    const id = c.req.param("id");
    const intent = UUID.test(id) ? await deps.getIntent(c.get("agent"), id.toLowerCase()) : null;
    if (intent === null) return fail(c, 404, "not_found", "No such intent for this agent.");
    return c.json(toWire(intent), 200);
  });

  return app;
}
