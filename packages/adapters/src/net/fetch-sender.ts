/**
 * Posts a webhook (unit 29). Five seconds at most; a redirect is never
 * followed and counts as a failure, so an address can't bounce a delivery
 * somewhere private. The answer's body is not read.
 */
import type { WebhookSender } from "@ase/application";

export const WEBHOOK_TIMEOUT_MS = 5_000;

export function fetchWebhookSender(
  fetcher: typeof fetch = fetch,
  timeoutMs = WEBHOOK_TIMEOUT_MS,
): WebhookSender {
  return {
    async post(url, headers, body) {
      try {
        const response = await fetcher(url, {
          method: "POST",
          headers,
          body,
          redirect: "manual",
          signal: AbortSignal.timeout(timeoutMs),
        });
        await response.body?.cancel();
        // An opaque redirect reads as status 0 in some fetch implementations.
        if (response.status < 100) return { kind: "failed", error: "redirected" };
        return { kind: "answered", status: response.status };
      } catch (error) {
        const name = error instanceof Error ? error.name : "";
        return {
          kind: "failed",
          error: name === "TimeoutError" ? "timed out" : "could not connect",
        };
      }
    },
  };
}
