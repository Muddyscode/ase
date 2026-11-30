import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { UnsupportedCurrencyError, type Currency } from "./currency";
import { InvalidDecimalError, MAX_DECIMAL_LENGTH, parseDecimal, toDecimalString } from "./decimal";
import { AmountOutOfRangeError, MAX_MINOR, MIN_MINOR, Money } from "./money";

describe("parseDecimal", () => {
  it.each([
    ["1500.50", 150050n],
    ["1500.5", 150050n],
    ["1500", 150000n],
    ["0.01", 1n],
    ["0", 0n],
    ["-20.00", -2000n],
    ["007.10", 710n],
  ])("parses %s as %s kobo", (text, minorUnits) => {
    expect(parseDecimal(text, "NGN").minor).toBe(minorUnits);
  });

  it.each([
    ["1.005", "too many decimals: refuse to round"],
    ["", "empty"],
    ["1.", "dangling point"],
    [".5", "no whole part"],
    ["+1", "plus sign"],
    [" 1", "leading space"],
    ["1 ", "trailing space"],
    ["1,000.00", "thousands separator"],
    ["1e3", "exponent"],
    ["NaN", "not a number"],
    ["--1", "double minus"],
    ["₦100", "currency symbol"],
  ])("rejects %j (%s)", (text) => {
    expect(() => parseDecimal(text, "NGN")).toThrow(InvalidDecimalError);
  });

  it("rejects non-strings from untyped callers", () => {
    expect(() => parseDecimal(12.5 as unknown as string, "USD")).toThrow(InvalidDecimalError);
  });

  it("rejects an unsupported currency", () => {
    expect(() => parseDecimal("1.00", "GBP" as Currency)).toThrow(UnsupportedCurrencyError);
  });

  it("rejects amounts past the 64-bit range", () => {
    expect(() => parseDecimal("92233720368547758.08", "USD")).toThrow(AmountOutOfRangeError);
    expect(parseDecimal("92233720368547758.07", "USD").minor).toBe(MAX_MINOR);
  });

  it("refuses absurdly long input before parsing it", () => {
    expect(() => parseDecimal("9".repeat(1_000_000), "NGN")).toThrow(InvalidDecimalError);
    expect(() => parseDecimal("9".repeat(MAX_DECIMAL_LENGTH + 1), "NGN")).toThrow(
      InvalidDecimalError,
    );
    // At the limit it still parses, and out-of-range keeps its own error code.
    expect(() => parseDecimal("9".repeat(MAX_DECIMAL_LENGTH), "NGN")).toThrow(
      AmountOutOfRangeError,
    );
    expect(parseDecimal("0".repeat(60) + "1.00", "NGN").minor).toBe(100n);
  });

  it("carries the invalid_decimal code", () => {
    try {
      parseDecimal("1.005", "USD");
      expect.unreachable();
    } catch (error) {
      expect((error as InvalidDecimalError).code).toBe("invalid_decimal");
    }
  });
});

describe("toDecimalString", () => {
  it.each([
    [150050n, "1500.50"],
    [1n, "0.01"],
    [10n, "0.10"],
    [0n, "0.00"],
    [-5n, "-0.05"],
    [-2000n, "-20.00"],
  ])("formats %s kobo as %s", (minorUnits, text) => {
    expect(toDecimalString(Money.of(minorUnits, "NGN"))).toBe(text);
  });

  it("formats the extremes", () => {
    expect(toDecimalString(Money.of(MIN_MINOR, "USD"))).toBe("-92233720368547758.08");
  });

  it("property: parse(format(m)) gives back m", () => {
    fc.assert(
      fc.property(
        fc.bigInt({ min: MIN_MINOR, max: MAX_MINOR }),
        fc.constantFrom<Currency>("NGN", "USD"),
        (minorUnits, c) => {
          const m = Money.of(minorUnits, c);
          expect(parseDecimal(toDecimalString(m), c).equals(m)).toBe(true);
        },
      ),
    );
  });
});
