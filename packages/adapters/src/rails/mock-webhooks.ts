/**
 * Signed webhooks for the mock rails (ADR 0010, 2.3).
 *
 * A mock provider signs each event body with HMAC-SHA256 under a shared
 * secret, hex in the `x-mock-signature` header, as most real providers do.
 * The receiver checks the signature in constant time and reads the body
 * strictly: anything it does not understand parses as null, which the
 * intake stores as unreadable rather than guessing.
 */
import { createHmac, timingSafeEqual } from "node:crypto";
import type { WebhookReceiver } from "@ase/application";
import {
  Money,
  isRailEventKind,
  type ChargeRequest,
  type RailEvent,
  type RailEventKind,
} from "@ase/domain";

export const MOCK_SIGNATURE_HEADER = "x-mock-signature";
export const MOCK_WEBHOOK_SECRET = "mock-webhook-secret";

/** One delivery, as the provider would POST it. */
export interface SignedDelivery {
  readonly rawBody: string;
  readonly headers: Readonly<Record<string, string>>;
}

interface Body {
  readonly id: string;
  readonly type: RailEventKind;
  readonly reference: string | null;
  readonly cardRef: string | null;
  readonly amountMinor: string | null;
  readonly currency: "NGN" | "USD" | null;
}

const hmac = (secret: string, body: string): string =>
  createHmac("sha256", secret).update(body, "utf8").digest("hex");

export function signEvent(secret: string, event: RailEvent): SignedDelivery {
  const body: Body = {
    id: event.eventKey,
    type: event.kind,
    reference: event.reference,
    cardRef: event.cardRef,
    amountMinor: event.amount === null ? null : event.amount.minor.toString(),
    currency: event.amount === null ? null : event.amount.currency,
  };
  const rawBody = JSON.stringify(body);
  return { rawBody, headers: { [MOCK_SIGNATURE_HEADER]: hmac(secret, rawBody) } };
}

/** A signed authorisation request, as the mock issuer would POST it. */
export function signAuthorisation(
  secret: string,
  req: { readonly requestId: string; readonly cardRef: string; readonly charge: ChargeRequest },
): SignedDelivery {
  const rawBody = JSON.stringify({
    requestId: req.requestId,
    cardRef: req.cardRef,
    merchant: req.charge.merchant,
    amountMinor: req.charge.amountMinor.toString(),
    currency: req.charge.currency,
  });
  return { rawBody, headers: { [MOCK_SIGNATURE_HEADER]: hmac(secret, rawBody) } };
}

const textOrNull = (v: unknown): string | null | undefined =>
  v === null ? null : typeof v === "string" && v.length > 0 && v.length <= 255 ? v : undefined;

export function mockReceiver(secret: string): WebhookReceiver {
  return {
    verify(rawBody, headers) {
      const given = headers[MOCK_SIGNATURE_HEADER];
      if (given === undefined || !/^[0-9a-f]{64}$/.test(given)) return false;
      const want = Buffer.from(hmac(secret, rawBody), "hex");
      return timingSafeEqual(Buffer.from(given, "hex"), want);
    },

    parse(rawBody) {
      let v: unknown;
      try {
        v = JSON.parse(rawBody);
      } catch {
        return null;
      }
      if (v === null || typeof v !== "object") return null;
      const o = v as Record<string, unknown>;
      const id = textOrNull(o["id"]);
      const reference = textOrNull(o["reference"]);
      const cardRef = textOrNull(o["cardRef"]);
      const type = o["type"];
      if (typeof id !== "string" || reference === undefined || cardRef === undefined) return null;
      if (!isRailEventKind(type)) return null;
      const minor = o["amountMinor"];
      const currency = o["currency"];
      let amount: Money | null = null;
      if (minor !== null || currency !== null) {
        if (typeof minor !== "string" || !/^[1-9][0-9]{0,17}$/.test(minor)) return null;
        if (currency !== "NGN" && currency !== "USD") return null;
        amount = Money.of(BigInt(minor), currency);
      }
      return { eventKey: id, kind: type, reference, cardRef, amount };
    },

    parseAuthorisation(rawBody) {
      let v: unknown;
      try {
        v = JSON.parse(rawBody);
      } catch {
        return null;
      }
      if (v === null || typeof v !== "object") return null;
      const o = v as Record<string, unknown>;
      const requestId = textOrNull(o["requestId"]);
      const cardRef = textOrNull(o["cardRef"]);
      const merchant = textOrNull(o["merchant"]);
      const minor = o["amountMinor"];
      const currency = o["currency"];
      if (typeof requestId !== "string" || typeof cardRef !== "string") return null;
      if (typeof merchant !== "string" || typeof currency !== "string") return null;
      if (typeof minor !== "string" || !/^[1-9][0-9]{0,17}$/.test(minor)) return null;
      return {
        requestId,
        cardRef,
        charge: { merchant, amountMinor: BigInt(minor), currency },
      };
    },
  };
}
