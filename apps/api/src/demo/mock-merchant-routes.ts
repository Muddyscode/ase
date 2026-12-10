/**
 * Mock Vercel's HTTP side (ADR 0012, 2.7): an invoice to read and a
 * checkout that takes card details. Mounted only by the demo process, under
 * /mock/merchants/vercel, never by the hosted API.
 */
import type { MockMerchant } from "@ase/adapters";
import { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";

const REF = /^[A-Za-z0-9_.:-]{1,64}$/;

export function mockMerchantRoutes(merchant: MockMerchant): Hono {
  const app = new Hono();

  app.get("/invoices/:ref", (c) => {
    const invoice = merchant.invoice(c.req.param("ref"));
    if (invoice === null) return c.json({ error: "no_such_invoice" }, 404);
    return c.json({
      ref: invoice.ref,
      merchant: merchant.domain,
      description: invoice.description,
      amount: { minor: invoice.amountMinor.toString(), currency: invoice.currency },
      status: invoice.status,
      paidWithLast4: invoice.paidWithLast4,
    });
  });

  app.post("/checkout", bodyLimit({ maxSize: 2048 }), async (c) => {
    let body: unknown;
    try {
      body = await c.req.json();
    } catch {
      return c.json({ status: "declined", reason: "bad_request" }, 400);
    }
    const o = (typeof body === "object" && body !== null ? body : {}) as Record<string, unknown>;
    const card = (typeof o["card"] === "object" && o["card"] !== null ? o["card"] : {}) as Record<
      string,
      unknown
    >;
    const orderRef = o["orderRef"];
    const { number, expMonth, expYear, cvc } = card;
    if (
      typeof orderRef !== "string" ||
      !REF.test(orderRef) ||
      typeof number !== "string" ||
      !/^\d{16}$/.test(number) ||
      typeof cvc !== "string" ||
      !/^\d{3}$/.test(cvc) ||
      typeof expMonth !== "number" ||
      typeof expYear !== "number"
    ) {
      return c.json({ status: "declined", reason: "bad_request" }, 400);
    }
    const answer = await merchant.checkout(orderRef, { number, expMonth, expYear, cvc });
    return c.json(answer, 200);
  });

  return app;
}
