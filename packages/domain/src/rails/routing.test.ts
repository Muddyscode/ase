import fc from "fast-check";
import { describe, expect, it } from "vitest";
import {
  InvalidProviderIdError,
  ProviderId,
  p95,
  rankProviders,
  type ProviderStats,
} from "./routing";

const stats = (id: string, over: Partial<ProviderStats> = {}): ProviderStats => ({
  providerId: ProviderId(id),
  succeeded: 0,
  failed: 0,
  unknown: 0,
  p95LatencyMs: null,
  headroomMinor: null,
  breakerOpen: false,
  ...over,
});

describe("ProviderId", () => {
  it("accepts the database's pattern and refuses anything else", () => {
    expect(ProviderId("mock-issuer_a1")).toBe("mock-issuer_a1");
    for (const bad of ["", "Mock", "a b", "x".repeat(65), "monnify!"]) {
      expect(() => ProviderId(bad)).toThrow(InvalidProviderIdError);
    }
  });
});

describe("rankProviders", () => {
  it("weighs success 0.5, latency 0.2, headroom 0.2, preference 0.1", () => {
    // Perfect on everything and preferred: 10,000.
    const perfect = stats("a", { succeeded: 50, p95LatencyMs: 0 });
    expect(rankProviders([perfect], 100n, ProviderId("a"))[0]?.score).toBe(10_000);
    // Same but not preferred: 9,000.
    expect(rankProviders([perfect], 100n)[0]?.score).toBe(9_000);
    // Half the calls failed: 5,000 x 0.5 + 2,000 + 2,000 = 6,500.
    const half = stats("b", { succeeded: 25, failed: 25, p95LatencyMs: 0 });
    expect(rankProviders([half], 100n)[0]?.score).toBe(6_500);
    // p95 of 2 s against the 4 s ceiling: latency scores half, so 9,000 - 1,000.
    const slow = stats("c", { succeeded: 10, p95LatencyMs: 2_000 });
    expect(rankProviders([slow], 100n)[0]?.score).toBe(8_000);
  });

  it("scores headroom 0 at exactly the amount and full at ten times it", () => {
    const at = stats("a", { headroomMinor: 100n });
    const full = stats("b", { headroomMinor: 1_000n });
    const mid = stats("c", { headroomMinor: 550n }); // halfway from 100 to 1,000
    const ranked = rankProviders([at, full, mid], 100n);
    expect(ranked.map((r) => [r.providerId, r.score])).toEqual([
      ["b", 9_000],
      ["c", 8_000],
      ["a", 7_000],
    ]);
  });

  it("leaves out an open breaker and a provider that cannot cover the amount", () => {
    const ranked = rankProviders(
      [stats("open", { breakerOpen: true }), stats("poor", { headroomMinor: 99n }), stats("ok")],
      100n,
    );
    expect(ranked.map((r) => r.providerId)).toEqual(["ok"]);
  });

  it("breaks ties by id, so the order never depends on input order", () => {
    fc.assert(
      fc.property(fc.shuffledSubarray(["a", "b", "c", "d"], { minLength: 1 }), (ids) => {
        const ranked = rankProviders(
          ids.map((id) => stats(id)),
          1n,
        );
        expect(ranked.map((r) => r.providerId)).toEqual([...ids].sort());
      }),
    );
  });

  it("is always 0 to 10,000 and puts a strictly better success rate first", () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 0, max: 50 }),
        fc.integer({ min: 0, max: 50 }),
        fc.integer({ min: 0, max: 10_000 }),
        (okA, okB, latency) => {
          const a = stats("a", { succeeded: okA, failed: 50 - okA, p95LatencyMs: latency });
          const b = stats("b", { succeeded: okB, failed: 50 - okB, p95LatencyMs: latency });
          const ranked = rankProviders([a, b], 1n);
          for (const r of ranked) {
            expect(r.score).toBeGreaterThanOrEqual(0);
            expect(r.score).toBeLessThanOrEqual(10_000);
          }
          if (okA > okB) expect(ranked[0]?.providerId).toBe("a");
          if (okB > okA) expect(ranked[0]?.providerId).toBe("b");
        },
      ),
    );
  });

  it("refuses a non-positive amount or nonsense counts", () => {
    expect(() => rankProviders([stats("a")], 0n)).toThrow(InvalidProviderIdError);
    expect(() => rankProviders([stats("a", { failed: -1 })], 1n)).toThrow(InvalidProviderIdError);
    expect(() => rankProviders([stats("a", { p95LatencyMs: 1.5 })], 1n)).toThrow(
      InvalidProviderIdError,
    );
  });
});

describe("p95", () => {
  it("uses the nearest rank", () => {
    expect(p95([])).toBeNull();
    expect(p95([7])).toBe(7);
    const hundred = Array.from({ length: 100 }, (_, i) => i + 1);
    expect(p95(hundred)).toBe(95);
    expect(p95([...hundred].reverse())).toBe(95);
    expect(p95(Array.from({ length: 50 }, (_, i) => i + 1))).toBe(48);
  });
});
