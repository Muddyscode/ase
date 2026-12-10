/**
 * A mock merchant with an agent checkout (ADR 0012, Q6 a): "mock Vercel".
 * It plays the merchant's side only. Card details arrive in a checkout
 * request, it charges them at the issuer (which asks Àṣẹ first), and on
 * approval marks the invoice paid and captures, which makes the issuer send
 * its signed capture webhook to Àṣẹ.
 *
 * Sandbox only: an in-memory list of invoices, nothing persisted, and it is
 * served only in the demo process with mocks on (never on the hosted API).
 */
import type { CardDetails } from "@ase/application";
import type { SignedDelivery } from "../rails/mock-webhooks";
import type { MockIssuer } from "../rails/mock-rails";

export interface MockInvoice {
  readonly ref: string;
  readonly description: string;
  /** Cents. */
  readonly amountMinor: bigint;
  readonly currency: "USD";
  status: "unpaid" | "paid";
  /** The last 4 of the card that paid it. The merchant keeps no more. */
  paidWithLast4: string | null;
}

export type MerchantAnswer =
  | { readonly status: "paid"; readonly merchantRef: string }
  | { readonly status: "declined"; readonly reason: string };

export interface MockMerchant {
  readonly domain: string;
  invoice(ref: string): MockInvoice | null;
  checkout(orderRef: string, card: CardDetails): Promise<MerchantAnswer>;
}

export interface MockMerchantOptions {
  readonly domain: string;
  readonly issuers: readonly MockIssuer[];
  /** Hands the issuer's signed capture webhook to Àṣẹ (as the issuer would POST it). */
  readonly deliver: (issuerId: string, delivery: SignedDelivery) => Promise<void>;
  readonly invoices: readonly Omit<MockInvoice, "status" | "paidWithLast4">[];
}

/** The demo's invoice: Vercel Pro for December 2026, $20.00. */
export const DEMO_INVOICES = [
  {
    ref: "INV-2026-12",
    description: "Vercel Pro, December 2026",
    amountMinor: 2_000n,
    currency: "USD" as const,
  },
];

export function mockMerchant(options: MockMerchantOptions): MockMerchant {
  const invoices = new Map<string, MockInvoice>(
    options.invoices.map((i) => [i.ref, { ...i, status: "unpaid", paidWithLast4: null }]),
  );
  // One checkout per invoice at a time, as a real checkout locks an order.
  const busy = new Set<string>();

  return {
    domain: options.domain,
    invoice: (ref) => invoices.get(ref) ?? null,

    async checkout(orderRef, card) {
      const invoice = invoices.get(orderRef);
      if (invoice === undefined) return { status: "declined", reason: "no_such_invoice" };
      if (invoice.status === "paid") return { status: "declined", reason: "already_paid" };
      if (busy.has(orderRef)) return { status: "declined", reason: "checkout_in_progress" };
      busy.add(orderRef);
      try {
        const issuer = options.issuers.find((i) => i.ownsNumber(card.number));
        if (issuer === undefined) return { status: "declined", reason: "card_not_recognised" };
        const { answer, cardRef } = await issuer.chargeCard(card, {
          merchant: options.domain,
          amountMinor: invoice.amountMinor,
          currency: invoice.currency,
        });
        if (answer.outcome !== "approve" || cardRef === null) {
          return {
            status: "declined",
            reason: answer.outcome === "approve" ? "error" : answer.reason,
          };
        }
        invoice.status = "paid";
        invoice.paidWithLast4 = card.number.slice(-4);
        // Capture at once: the issuer signs a capture event and sends it to Àṣẹ.
        await options.deliver(issuer.id, issuer.capture(cardRef, invoice.amountMinor));
        return { status: "paid", merchantRef: invoice.ref };
      } finally {
        busy.delete(orderRef);
      }
    },
  };
}
