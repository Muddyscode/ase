/**
 * Ranking providers (blueprint section 4, ADR 0009 section 2.6).
 *
 * Every score is whole basis points (0 to 10,000), so the ranking is exact
 * and the same inputs always give the same order. No floats.
 */
import { DomainError } from "../errors";

declare const brand: unique symbol;
/** A rail provider's id, as stored in rail_attempts.provider_id. */
export type ProviderId = string & { readonly [brand]: "ProviderId" };

const PROVIDER_ID = /^[a-z0-9_-]{1,64}$/;

export class InvalidProviderIdError extends DomainError {
  readonly code = "invalid_provider_id";
}

export function ProviderId(value: string): ProviderId {
  if (!PROVIDER_ID.test(value)) {
    throw new InvalidProviderIdError(`a provider id is 1 to 64 of a-z, 0-9, _ and -: ${value}`);
  }
  return value as ProviderId;
}

/** The blueprint's weights, in basis points of the total score. */
export const RANK_WEIGHTS = {
  success: 5_000n,
  latency: 2_000n,
  headroom: 2_000n,
  preference: 1_000n,
} as const;
const WHOLE = 10_000n;

/** The card deadline: a p95 at or beyond it scores 0 on latency. */
export const LATENCY_CEILING_MS = 4_000;
/** Headroom of this many times the amount, or more, scores full marks. */
export const HEADROOM_FULL_MULTIPLE = 10n;
/** The window the blueprint scores on. */
export const STATS_WINDOW = 50;

/** What the router knows about one provider. */
export interface ProviderStats {
  readonly providerId: ProviderId;
  /** Outcomes of its latest calls, at most STATS_WINDOW in total. */
  readonly succeeded: number;
  readonly failed: number;
  readonly unknown: number;
  /** null when it has no calls with a measured latency. */
  readonly p95LatencyMs: number | null;
  /** Money it can still move, in the amount's minor units; null when it does not say. */
  readonly headroomMinor: bigint | null;
  readonly breakerOpen: boolean;
}

export interface RankedProvider {
  readonly providerId: ProviderId;
  /** 0 to 10,000. */
  readonly score: number;
}

const bps = (num: bigint, den: bigint): bigint => (den <= 0n ? WHOLE : (num * WHOLE) / den);

function successScore(s: ProviderStats): bigint {
  const total = s.succeeded + s.failed + s.unknown;
  // A provider with no history is tried: full marks until it proves otherwise.
  return total === 0 ? WHOLE : bps(BigInt(s.succeeded), BigInt(total));
}

function latencyScore(s: ProviderStats): bigint {
  if (s.p95LatencyMs === null) return WHOLE;
  const p95 = BigInt(Math.max(0, Math.min(s.p95LatencyMs, LATENCY_CEILING_MS)));
  const ceiling = BigInt(LATENCY_CEILING_MS);
  return bps(ceiling - p95, ceiling);
}

/** 0 at exactly the amount, rising linearly to full at 10 times the amount. */
function headroomScore(s: ProviderStats, amountMinor: bigint): bigint {
  if (s.headroomMinor === null) return WHOLE;
  const full = amountMinor * HEADROOM_FULL_MULTIPLE;
  if (s.headroomMinor >= full) return WHOLE;
  return bps(s.headroomMinor - amountMinor, full - amountMinor);
}

function assertStats(s: ProviderStats): void {
  for (const n of [s.succeeded, s.failed, s.unknown]) {
    if (!Number.isSafeInteger(n) || n < 0) {
      throw new InvalidProviderIdError("call counts must be whole numbers, zero or more");
    }
  }
  if (s.p95LatencyMs !== null && (!Number.isSafeInteger(s.p95LatencyMs) || s.p95LatencyMs < 0)) {
    throw new InvalidProviderIdError("p95 latency must be whole milliseconds, zero or more");
  }
}

/**
 * Providers that may be called for `amountMinor`, best first. A provider
 * with its breaker open, or without enough headroom for the amount, is left
 * out entirely. Ties go to the provider id, alphabetically.
 */
export function rankProviders(
  stats: readonly ProviderStats[],
  amountMinor: bigint,
  preferred: ProviderId | null = null,
): readonly RankedProvider[] {
  if (amountMinor <= 0n) throw new InvalidProviderIdError("the amount must be positive");
  const ranked: { providerId: ProviderId; score: bigint }[] = [];
  for (const s of stats) {
    assertStats(s);
    if (s.breakerOpen) continue;
    if (s.headroomMinor !== null && s.headroomMinor < amountMinor) continue;
    const score =
      (RANK_WEIGHTS.success * successScore(s) +
        RANK_WEIGHTS.latency * latencyScore(s) +
        RANK_WEIGHTS.headroom * headroomScore(s, amountMinor) +
        RANK_WEIGHTS.preference * (s.providerId === preferred ? WHOLE : 0n)) /
      WHOLE;
    ranked.push({ providerId: s.providerId, score });
  }
  ranked.sort((a, b) =>
    a.score === b.score
      ? a.providerId < b.providerId
        ? -1
        : a.providerId > b.providerId
          ? 1
          : 0
      : a.score > b.score
        ? -1
        : 1,
  );
  return ranked.map((r) => Object.freeze({ providerId: r.providerId, score: Number(r.score) }));
}

/** p95 of whole-millisecond latencies, nearest-rank; null for none. */
export function p95(latencies: readonly number[]): number | null {
  if (latencies.length === 0) return null;
  const sorted = [...latencies].sort((a, b) => a - b);
  // Nearest rank: ceil(0.95 n), in whole numbers.
  const rank = Math.trunc((95 * sorted.length + 99) / 100);
  return sorted[rank - 1] ?? null;
}
