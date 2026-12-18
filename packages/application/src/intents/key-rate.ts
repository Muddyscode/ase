/**
 * A key's requests a minute (ADR 0018, 4.1 and Q1 a; rule 41).
 *
 * Every request an agent makes with a key that has a per-minute limit is
 * counted in Postgres, one row per key and minute, so the count is right
 * across every copy of the API. Above the limit the API answers 429 with
 * Retry-After: the seconds until the next minute starts.
 *
 * If the counter cannot answer, the request goes on. A per-minute limit
 * protects the service, not money: the per-payment and per-day limits, the
 * mandate and the approval ladder still judge every payment.
 */
import type { Instant } from "@ase/domain";
import type { Clock, KeyGrant } from "../ports";

export interface KeyRequestCounter {
  /** Counts this request and answers the key's count so far in this minute. */
  count(keyId: string, at: Instant): Promise<number>;
}

export type KeyRateAnswer =
  | { readonly allowed: true }
  | { readonly allowed: false; readonly limit: number; readonly retryAfterSeconds: number };

const MINUTE_MS = 60_000;

/** Whole seconds until the next minute starts, at least 1. */
export const secondsToNextMinute = (now: Instant): number =>
  Math.max(1, Math.ceil((MINUTE_MS - (now % MINUTE_MS)) / 1000));

export function keyRequestRate(deps: {
  readonly counter: KeyRequestCounter;
  readonly clock: Clock;
  /** Told when the counter failed, for the log. */
  readonly onError?: (error: unknown) => void;
}) {
  return async (key: KeyGrant): Promise<KeyRateAnswer> => {
    const limit = key.limitRequestsPerMinute;
    // No limit: nothing is counted, so no extra database write.
    if (limit === null) return { allowed: true };
    const now = deps.clock.now();
    let count: number;
    try {
      count = await deps.counter.count(key.keyId, now);
    } catch (error) {
      deps.onError?.(error);
      return { allowed: true };
    }
    if (count <= limit) return { allowed: true };
    return { allowed: false, limit, retryAfterSeconds: secondsToNextMinute(now) };
  };
}
