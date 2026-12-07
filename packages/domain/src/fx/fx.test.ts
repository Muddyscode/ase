import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { Money, MAX_MINOR } from "../money/money";
import { instant } from "../time/instant";
import {
  InvalidFxInputError,
  MAX_RATE_AGE_MS,
  MAX_RATE_MICRO,
  QUOTE_TTL_MS,
  RATE_DIVISOR,
  isQuoteExpired,
  lockQuote,
  quoteFor,
  rateDecimal,
  rateMovedBeyond,
  rateProblem,
  sellMinorFor,
  type FxRate,
} from "./fx";

const NOW = instant(1_800_000_000_000);
const N1600 = 160_000_000_000n; // N1,600.00 per dollar
const usd = (cents: bigint) => Money.of(cents, "USD");
const rate = (rateMicro: bigint, asOf = NOW, source = "mock"): FxRate => ({
  rateMicro,
  asOf,
  source,
});

describe("sellMinorFor", () => {
  it("prices $20.00 at N1,600.00 as N32,000.00 (the ADR 0002 example)", () => {
    expect(sellMinorFor(2_000n, N1600)).toBe(3_200_000n);
  });

  it("rounds up to the next kobo, never down", () => {
    // 1 cent at N1,600.00 is N16.00, exactly 1,600 kobo. One micro-kobo
    // more per dollar makes it a hair over 1,600 kobo, which rounds up to 1,601.
    expect(sellMinorFor(1n, N1600)).toBe(1_600n);
    expect(sellMinorFor(1n, N1600 + 1n)).toBe(1_601n);
  });

  it("is never below the exact cost and never a whole kobo above it", () => {
    fc.assert(
      fc.property(
        fc.bigInt({ min: 1n, max: 100_000_000_000n }),
        fc.bigInt({ min: 1n, max: MAX_RATE_MICRO }),
        (buy, r) => {
          const sell = sellMinorFor(buy, r);
          const exact = buy * r; // in kobo x RATE_DIVISOR
          expect(sell * RATE_DIVISOR >= exact).toBe(true);
          expect((sell - 1n) * RATE_DIVISOR < exact).toBe(true);
        },
      ),
      { numRuns: 2_000 },
    );
  });

  it("refuses zero or negative inputs", () => {
    expect(() => sellMinorFor(0n, N1600)).toThrow(InvalidFxInputError);
    expect(() => sellMinorFor(1n, 0n)).toThrow(InvalidFxInputError);
  });
});

describe("rateProblem", () => {
  it.each([
    ["a fresh, sane rate", rate(N1600), null],
    ["zero", rate(0n), "not_positive"],
    ["negative", rate(-1n), "not_positive"],
    ["absurdly large", rate(MAX_RATE_MICRO + 1n), "too_large"],
    ["from the future", rate(N1600, instant(NOW + 1)), "future"],
    ["exactly 60 s old", rate(N1600, instant(NOW - MAX_RATE_AGE_MS)), null],
    ["older than 60 s", rate(N1600, instant(NOW - MAX_RATE_AGE_MS - 1)), "stale"],
    ["an empty source", rate(N1600, NOW, ""), "bad_source"],
    ["a source with a space", rate(N1600, NOW, "my feed"), "bad_source"],
    ["a source too long", rate(N1600, NOW, "x".repeat(65)), "bad_source"],
  ])("%s", (_name, r, expected) => {
    expect(rateProblem(r, NOW)).toBe(expected);
  });
});

describe("quoteFor", () => {
  it("writes an unlocked quote valid for 60 s", () => {
    const q = quoteFor(usd(2_000n), rate(N1600), NOW);
    expect(q.sell).toEqual(Money.of(3_200_000n, "NGN"));
    expect(q.buy).toEqual(usd(2_000n));
    expect(q.expiresAt).toBe(NOW + QUOTE_TTL_MS);
    expect(q.lockedAt).toBeNull();
    expect(q.source).toBe("mock");
  });

  it("refuses naira, zero, an unusable rate, or a cost past bigint", () => {
    expect(() => quoteFor(Money.of(100n, "NGN"), rate(N1600), NOW)).toThrow(InvalidFxInputError);
    expect(() => quoteFor(usd(0n), rate(N1600), NOW)).toThrow(InvalidFxInputError);
    expect(() => quoteFor(usd(1n), rate(0n), NOW)).toThrow(InvalidFxInputError);
    expect(() => quoteFor(usd(MAX_MINOR), rate(MAX_RATE_MICRO), NOW)).toThrow(InvalidFxInputError);
  });
});

describe("expiry and lock (the done-when: expired quotes are rejected)", () => {
  const q = quoteFor(usd(2_000n), rate(N1600), NOW);

  it("locks a fresh quote, and at exactly expires_at", () => {
    expect(lockQuote(q, NOW)).toEqual({ kind: "locked", quote: { ...q, lockedAt: NOW } });
    const atEdge = lockQuote(q, q.expiresAt);
    expect(atEdge.kind).toBe("locked");
    expect(isQuoteExpired(q, q.expiresAt)).toBe(false);
  });

  it("refuses an expired quote, one millisecond after expires_at or any time later", () => {
    fc.assert(
      fc.property(fc.integer({ min: 1, max: 10 * QUOTE_TTL_MS }), (late) => {
        const at = instant(q.expiresAt + late);
        expect(isQuoteExpired(q, at)).toBe(true);
        expect(lockQuote(q, at)).toEqual({ kind: "quote_expired" });
      }),
    );
  });

  it("refuses a second lock", () => {
    const first = lockQuote(q, NOW);
    if (first.kind !== "locked") throw new Error("expected a lock");
    expect(lockQuote(first.quote, NOW)).toEqual({ kind: "already_locked" });
  });

  it("refuses to lock before the quote exists", () => {
    expect(() => lockQuote(q, instant(NOW - 1))).toThrow(InvalidFxInputError);
  });
});

describe("rateMovedBeyond (the done-when: tolerance triggers review)", () => {
  it("2% of N1,600.00 is N32.00: exactly at it passes, beyond it does not", () => {
    const edge = 163_200_000_000n; // N1,632.00
    expect(rateMovedBeyond(N1600, edge, 200)).toBe(false);
    expect(rateMovedBeyond(N1600, edge + 1n, 200)).toBe(true);
    // Both directions (A5).
    expect(rateMovedBeyond(N1600, 156_800_000_000n, 200)).toBe(false);
    expect(rateMovedBeyond(N1600, 156_800_000_000n - 1n, 200)).toBe(true);
  });

  it("a tolerance of 0 reviews any move at all; an unchanged rate always passes", () => {
    expect(rateMovedBeyond(N1600, N1600, 0)).toBe(false);
    expect(rateMovedBeyond(N1600, N1600 + 1n, 0)).toBe(true);
  });

  it("agrees with an exact-fraction comparison on random rates", () => {
    fc.assert(
      fc.property(
        fc.bigInt({ min: 1n, max: MAX_RATE_MICRO }),
        fc.bigInt({ min: 1n, max: MAX_RATE_MICRO }),
        fc.integer({ min: 0, max: 10_000 }),
        (ref, cur, bps) => {
          // |cur - ref| / ref > bps / 10000, cross-multiplied the other way round.
          const diff = cur > ref ? cur - ref : ref - cur;
          const slow = diff * 10_000n - BigInt(bps) * ref > 0n;
          expect(rateMovedBeyond(ref, cur, bps)).toBe(slow);
          // And symmetric in direction around the reference.
          const mirrored = ref * 2n - cur;
          if (mirrored > 0n) {
            expect(rateMovedBeyond(ref, mirrored, bps)).toBe(slow);
          }
        },
      ),
      { numRuns: 2_000 },
    );
  });

  it("refuses a tolerance outside 0 to 10,000 whole bps", () => {
    expect(() => rateMovedBeyond(N1600, N1600, -1)).toThrow(InvalidFxInputError);
    expect(() => rateMovedBeyond(N1600, N1600, 10_001)).toThrow(InvalidFxInputError);
    expect(() => rateMovedBeyond(N1600, N1600, 1.5)).toThrow(InvalidFxInputError);
  });
});

describe("rateDecimal", () => {
  it.each([
    [N1600, "1600.00000000"],
    [1n, "0.00000001"],
    [123_456_789n, "1.23456789"],
  ])("%s is %s naira per dollar", (micro, text) => {
    expect(rateDecimal(micro)).toBe(text);
  });
});
