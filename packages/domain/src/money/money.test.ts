import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { UnsupportedCurrencyError, type Currency } from "./currency";
import {
  AmountOutOfRangeError,
  CurrencyMismatchError,
  InvalidAllocationError,
  InvalidAmountError,
  MAX_MINOR,
  MIN_MINOR,
  Money,
} from "./money";

const naira = (minor: bigint) => Money.of(minor, "NGN");
const dollars = (minor: bigint) => Money.of(minor, "USD");

const currency = fc.constantFrom<Currency>("NGN", "USD");
/** Amounts well inside the range so sums of a few never overflow. */
const minor = fc.bigInt({ min: -(10n ** 15n), max: 10n ** 15n });
const money = fc.tuple(minor, currency).map(([m, c]) => Money.of(m, c));

describe("Money construction", () => {
  it("holds bigint minor units and a currency", () => {
    const m = naira(150050n);
    expect(m.minor).toBe(150050n);
    expect(m.currency).toBe("NGN");
  });

  it("is frozen", () => {
    const m = naira(1n);
    expect(Object.isFrozen(m)).toBe(true);
    expect(() => {
      (m as { minor: bigint }).minor = 2n;
    }).toThrow(TypeError);
  });

  it("rejects a float or any non-bigint amount", () => {
    expect(() => Money.of(1.5 as unknown as bigint, "NGN")).toThrow(InvalidAmountError);
    expect(() => Money.of(100 as unknown as bigint, "NGN")).toThrow(InvalidAmountError);
    expect(() => Money.of("100" as unknown as bigint, "NGN")).toThrow(InvalidAmountError);
  });

  it("rejects unsupported currencies", () => {
    expect(() => Money.of(1n, "EUR" as Currency)).toThrow(UnsupportedCurrencyError);
    expect(() => Money.of(1n, "toString" as Currency)).toThrow(UnsupportedCurrencyError);
  });

  it("accepts the 64-bit limits and rejects anything past them", () => {
    expect(naira(MAX_MINOR).minor).toBe(MAX_MINOR);
    expect(naira(MIN_MINOR).minor).toBe(MIN_MINOR);
    expect(() => naira(MAX_MINOR + 1n)).toThrow(AmountOutOfRangeError);
    expect(() => naira(MIN_MINOR - 1n)).toThrow(AmountOutOfRangeError);
  });

  it("rejects arithmetic that would overflow storage", () => {
    expect(() => naira(MAX_MINOR).plus(naira(1n))).toThrow(AmountOutOfRangeError);
    expect(() => naira(MIN_MINOR).negate()).toThrow(AmountOutOfRangeError);
    expect(() => naira(MAX_MINOR).times(2n)).toThrow(AmountOutOfRangeError);
  });

  it("has a zero for each currency", () => {
    expect(Money.zero("USD").equals(dollars(0n))).toBe(true);
  });
});

describe("Money arithmetic", () => {
  it("adds, subtracts, negates and takes absolute values", () => {
    expect(naira(150n).plus(naira(50n)).minor).toBe(200n);
    expect(naira(150n).minus(naira(200n)).minor).toBe(-50n);
    expect(naira(5n).negate().minor).toBe(-5n);
    expect(naira(-5n).abs().minor).toBe(5n);
    expect(naira(5n).abs().minor).toBe(5n);
  });

  it("multiplies by whole numbers only", () => {
    expect(dollars(250n).times(3n).minor).toBe(750n);
    expect(() => dollars(250n).times(1.5 as unknown as bigint)).toThrow(InvalidAmountError);
  });

  it("never mutates its operands", () => {
    const a = naira(100n);
    const b = naira(1n);
    a.plus(b);
    a.minus(b);
    a.negate();
    expect(a.minor).toBe(100n);
    expect(b.minor).toBe(1n);
  });

  it("throws on every operation that mixes currencies", () => {
    const n = naira(100n);
    const d = dollars(100n);
    expect(() => n.plus(d)).toThrow(CurrencyMismatchError);
    expect(() => n.minus(d)).toThrow(CurrencyMismatchError);
    expect(() => n.compare(d)).toThrow(CurrencyMismatchError);
    expect(() => n.greaterThan(d)).toThrow(CurrencyMismatchError);
    expect(() => n.lessThan(d)).toThrow(CurrencyMismatchError);
  });

  it("reports the mismatch code and both currencies", () => {
    try {
      naira(1n).plus(dollars(1n));
      expect.unreachable();
    } catch (error) {
      expect(error).toBeInstanceOf(CurrencyMismatchError);
      const e = error as CurrencyMismatchError;
      expect(e.code).toBe("currency_mismatch");
      expect([e.left, e.right]).toEqual(["NGN", "USD"]);
    }
  });

  it("compares and tests sign", () => {
    expect(naira(1n).compare(naira(2n))).toBe(-1);
    expect(naira(2n).compare(naira(2n))).toBe(0);
    expect(naira(3n).compare(naira(2n))).toBe(1);
    expect(naira(3n).greaterThan(naira(2n))).toBe(true);
    expect(naira(1n).lessThan(naira(2n))).toBe(true);
    expect(naira(0n).isZero()).toBe(true);
    expect(naira(1n).isPositive()).toBe(true);
    expect(naira(-1n).isNegative()).toBe(true);
  });

  it("treats equal amounts in different currencies as not equal", () => {
    expect(naira(100n).equals(dollars(100n))).toBe(false);
    expect(naira(100n).equals(naira(100n))).toBe(true);
  });

  it("property: plus then minus returns the original", () => {
    fc.assert(
      fc.property(money, minor, (m, delta) => {
        const d = Money.of(delta, m.currency);
        expect(m.plus(d).minus(d).equals(m)).toBe(true);
      }),
    );
  });
});

describe("Money allocation", () => {
  it("gives the leftover unit to the share that lost most in rounding (ADR 0002, A5)", () => {
    // 5 split 1:3 is exactly 1.25 and 3.75; the closest whole split is 1 and 4.
    const parts = Money.of(5n, "NGN")
      .allocate([1n, 3n])
      .map((m) => m.minor);
    expect(parts).toEqual([1n, 4n]);
  });

  it("splits 100 kobo three ways as 34, 33, 33", () => {
    expect(
      naira(100n)
        .split(3)
        .map((m) => m.minor),
    ).toEqual([34n, 33n, 33n]);
  });

  it("gives leftover units to the earliest shares", () => {
    expect(
      naira(5n)
        .allocate([1n, 1n, 1n])
        .map((m) => m.minor),
    ).toEqual([2n, 2n, 1n]);
  });

  it("splits by ratio", () => {
    expect(
      naira(1000n)
        .allocate([70n, 20n, 10n])
        .map((m) => m.minor),
    ).toEqual([700n, 200n, 100n]);
    expect(
      naira(1n)
        .allocate([1n, 1n])
        .map((m) => m.minor),
    ).toEqual([1n, 0n]);
  });

  it("never gives the extra unit to a share that was already exact", () => {
    // Exact shares: 3, 1.5, 1.5. The first is whole, so the leftover kobo goes
    // to a share that was actually rounded down (found by fast-check).
    expect(
      naira(6n)
        .allocate([2n, 1n, 1n])
        .map((m) => m.minor),
    ).toEqual([3n, 2n, 1n]);
    expect(
      naira(-6n)
        .allocate([2n, 1n, 1n])
        .map((m) => m.minor),
    ).toEqual([-3n, -2n, -1n]);
  });

  it("gives the extra unit to the share that lost most in rounding", () => {
    // Exact shares: 3.5, 1.75, 1.75. Leftover 2 goes to the two 1.75 shares.
    expect(
      naira(7n)
        .allocate([2n, 1n, 1n])
        .map((m) => m.minor),
    ).toEqual([3n, 2n, 2n]);
  });

  it("reproduces the fast-check counterexample", () => {
    const ratios = [153n, 519n, 4n, 247n, 998n, 497n, 173n, 477n, 974n, 1n, 452n, 103n];
    const m = naira(-398312879094306n);
    const total = ratios.reduce((a, r) => a + r, 0n);
    const parts = m.allocate(ratios);
    expect(parts.reduce((a, p) => a + p.minor, 0n)).toBe(m.minor);
    parts.forEach((part, i) => {
      const diff = part.minor * total - m.minor * (ratios[i] ?? 0n);
      expect(diff < total && diff > -total).toBe(true);
    });
  });

  it("gives zero-ratio shares nothing", () => {
    expect(
      naira(5n)
        .allocate([0n, 1n, 1n])
        .map((m) => m.minor),
    ).toEqual([0n, 3n, 2n]);
  });

  it("is symmetric for negative amounts", () => {
    expect(
      naira(-100n)
        .split(3)
        .map((m) => m.minor),
    ).toEqual([-34n, -33n, -33n]);
  });

  it("keeps the currency", () => {
    expect(
      dollars(10n)
        .split(2)
        .every((m) => m.currency === "USD"),
    ).toBe(true);
  });

  it("rejects bad ratios and part counts", () => {
    expect(() => naira(1n).allocate([])).toThrow(InvalidAllocationError);
    expect(() => naira(1n).allocate([0n, 0n])).toThrow(InvalidAllocationError);
    expect(() => naira(1n).allocate([1n, -1n])).toThrow(InvalidAllocationError);
    expect(() => naira(1n).allocate([0.5 as unknown as bigint])).toThrow(InvalidAllocationError);
    expect(() => naira(1n).split(0)).toThrow(InvalidAllocationError);
    expect(() => naira(1n).split(1.5)).toThrow(InvalidAllocationError);
    expect(() => naira(1n).split(-2)).toThrow(InvalidAllocationError);
  });

  const ratios = fc
    .array(fc.bigInt({ min: 0n, max: 1_000n }), { minLength: 1, maxLength: 12 })
    .filter((rs) => rs.some((r) => r > 0n));

  it("property: allocation conserves the total exactly", () => {
    fc.assert(
      fc.property(money, ratios, (m, rs) => {
        const parts = m.allocate(rs);
        const sum = parts.reduce((acc, p) => acc.plus(p), Money.zero(m.currency));
        expect(sum.equals(m)).toBe(true);
        expect(parts).toHaveLength(rs.length);
      }),
    );
  });

  it("property: each part is within one minor unit of its exact share", () => {
    fc.assert(
      fc.property(money, ratios, (m, rs) => {
        const total = rs.reduce((a, r) => a + r, 0n);
        m.allocate(rs).forEach((part, i) => {
          const ratio = rs[i] ?? 0n;
          // |part * total - m * ratio| < total  <=>  |part - exact share| < 1 unit
          const diff = part.minor * total - m.minor * ratio;
          expect(diff < total && diff > -total).toBe(true);
          if (ratio === 0n) expect(part.isZero()).toBe(true);
        });
      }),
    );
  });

  it("property: allocation is deterministic", () => {
    fc.assert(
      fc.property(money, ratios, (m, rs) => {
        const a = m.allocate(rs).map((p) => p.minor);
        const b = m.allocate(rs).map((p) => p.minor);
        expect(a).toEqual(b);
      }),
    );
  });

  it("handles the extreme of the range without overflow", () => {
    const parts = naira(MIN_MINOR).split(3);
    expect(parts.reduce((a, p) => a + p.minor, 0n)).toBe(MIN_MINOR);
  });
});
