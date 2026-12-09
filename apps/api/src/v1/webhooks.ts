/**
 * Provider webhooks (ADR 0010, 2.3) and the card authorisation request
 * (ADR 0010, 2.7). Both read the raw body as text: a signature covers the
 * exact bytes, so nothing may parse and re-encode it first.
 *
 * Intake only records: a verified event is stored once and its work queued;
 * the worker applies it. So a provider's retry, or two copies at once, can
 * never move money twice (the three walls, ADR 0010 2.4).
 */
import {
  MAX_WEBHOOK_BYTES,
  authoriseRequest,
  decideCharge,
  receiveWebhook,
  receiverFor,
} from "@ase/application";
import type { ProviderId } from "@ase/domain";
import { Hono, type Context } from "hono";
import type { ApiDeps } from "../deps.js";
import { fail } from "../http.js";

/** Header names lower-cased, as fetch's Headers gives them. */
function headersOf(c: Context): Record<string, string> {
  const out: Record<string, string> = {};
  c.req.raw.headers.forEach((value, name) => {
    out[name] = value;
  });
  return out;
}

/** A declared length over the limit is refused before the body is read. */
function tooBig(c: Context): boolean {
  const declared = Number(c.req.header("content-length") ?? "0");
  return Number.isFinite(declared) && declared > MAX_WEBHOOK_BYTES;
}

/**
 * The body as text, reading no more than the limit even when no length was
 * declared; null if it is longer. Signatures cover these exact bytes.
 */
async function bodyWithin(c: Context): Promise<string | null> {
  const stream = c.req.raw.body;
  if (stream === null) return "";
  const reader: ReadableStreamDefaultReader<Uint8Array> = stream.getReader();
  const parts: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > MAX_WEBHOOK_BYTES) {
      await reader.cancel();
      return null;
    }
    parts.push(value);
  }
  return Buffer.concat(parts).toString("utf8");
}

export function webhookRoutes(deps: ApiDeps): Hono {
  const app = new Hono();
  const execution = deps.execution;

  // Before /:rail/:provider, so "authorise" is never read as a provider.
  app.post("/card/:issuer/authorise", async (c) => {
    if (tooBig(c)) return fail(c, 413, "payload_too_large", "The body is too large.");
    const issuer = c.req.param("issuer");
    const receiver = receiverFor(execution, "card", issuer);
    if (receiver?.parseAuthorisation === undefined) {
      return fail(c, 404, "not_found", "No such issuer.");
    }
    const rawBody = await bodyWithin(c);
    if (rawBody === null) return fail(c, 413, "payload_too_large", "The body is too large.");
    let verified: boolean;
    try {
      verified = receiver.verify(rawBody, headersOf(c));
    } catch {
      verified = false;
    }
    if (!verified) return fail(c, 401, "unauthorized", "The signature did not check.");
    const req = receiver.parseAuthorisation(rawBody);
    // Unreadable: the issuer gets no approval, and declines on its own.
    if (req === null) return fail(c, 400, "validation_failed", "The request could not be read.");
    const answer = await authoriseRequest(execution, decideCharge, {
      issuerId: issuer as ProviderId,
      requestId: req.requestId,
      cardRef: req.cardRef,
      charge: req.charge,
    });
    return c.json(answer);
  });

  app.post("/:rail/:provider", async (c) => {
    if (tooBig(c)) return fail(c, 413, "payload_too_large", "The body is too large.");
    const rawBody = await bodyWithin(c);
    if (rawBody === null) return fail(c, 413, "payload_too_large", "The body is too large.");
    const result = await receiveWebhook(
      {
        rails: execution.rails,
        store: execution.store,
        clock: execution.clock,
        sha256Hex: deps.sha256Hex,
      },
      c.req.param("rail"),
      c.req.param("provider"),
      rawBody,
      headersOf(c),
    );
    switch (result.status) {
      case 413:
        return fail(c, 413, "payload_too_large", "The body is too large.");
      case 404:
        return fail(c, 404, "not_found", "No such provider.");
      case 401:
        return fail(c, 401, "unauthorized", "The signature did not check.");
      case 200:
        // The same answer for a first delivery and a replay: the provider
        // only needs to know it may stop sending.
        return c.json({ received: true });
    }
  });

  return app;
}
