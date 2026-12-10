/**
 * MerchantCheckout over HTTP (ADR 0012, 2.2). Card details are posted only
 * to an endpoint in `endpoints`, which comes from our own configuration and
 * never from an agent. Nothing here logs the request.
 */
import type { CheckoutResult, MerchantCheckout } from "@ase/application";

export type FetchLike = (url: string, init: RequestInit) => Promise<Response>;

export interface HttpCheckoutOptions {
  /** Merchant domain to its checkout URL (or, in the demo process, its path). */
  readonly endpoints: Readonly<Record<string, string>>;
  readonly fetch: FetchLike;
}

const TEXT = /^[A-Za-z0-9_.:-]{1,128}$/;

export function httpMerchantCheckout(options: HttpCheckoutOptions): MerchantCheckout {
  const endpointOf = (merchant: string): string | null =>
    Object.hasOwn(options.endpoints, merchant) ? (options.endpoints[merchant] ?? null) : null;

  return {
    supports: (merchant) => endpointOf(merchant) !== null,

    async pay(merchant, req, deadlineMs): Promise<CheckoutResult> {
      const url = endpointOf(merchant);
      if (url === null) return { status: "declined", reason: "no_checkout" };
      let res: Response;
      try {
        res = await options.fetch(url, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            orderRef: req.orderRef,
            amount: { minor: req.amount.minor.toString(), currency: req.amount.currency },
            card: req.card,
          }),
          signal: AbortSignal.timeout(deadlineMs),
          redirect: "error",
        });
      } catch {
        // Timed out or the connection broke: it may or may not have charged.
        return { status: "unknown" };
      }
      let body: unknown;
      try {
        body = await res.json();
      } catch {
        return { status: "unknown" };
      }
      const o = (typeof body === "object" && body !== null ? body : {}) as Record<string, unknown>;
      // Only short tokens from the merchant are passed on: nothing it writes
      // reaches an agent as free text (ADR 0012, A10).
      if (res.ok && o["status"] === "paid") {
        const ref = o["merchantRef"];
        return {
          status: "paid",
          merchantRef: typeof ref === "string" && TEXT.test(ref) ? ref : "paid",
        };
      }
      if (o["status"] === "declined") {
        const reason =
          typeof o["reason"] === "string" && TEXT.test(o["reason"]) ? o["reason"] : "declined";
        return { status: "declined", reason };
      }
      return { status: "unknown" };
    },
  };
}
