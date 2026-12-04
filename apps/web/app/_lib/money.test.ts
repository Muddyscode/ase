import { describe, expect, it } from "vitest";
import { formatMinor, formatRate, nairaFor } from "./money.js";

describe("formatMinor", () => {
  it("formats cents and kobo with grouping", () => {
    expect(formatMinor(5000n, "USD")).toBe("$50.00");
    expect(formatMinor(7_692_000n, "NGN")).toBe("₦76,920.00");
    expect(formatMinor(5n, "USD")).toBe("$0.05");
    expect(formatMinor(123_456_789n, "NGN")).toBe("₦1,234,567.89");
  });

  it("keeps the sign", () => {
    expect(formatMinor(-250n, "USD")).toBe("-$2.50");
  });
});

describe("formatRate", () => {
  it("shows naira per dollar", () => {
    expect(formatRate(153_840n)).toBe("₦1,538.40/$");
  });
});

describe("nairaFor", () => {
  const rate = 153_840n;

  it("converts whole dollars exactly", () => {
    expect(nairaFor(5000n, rate)).toBe(7_692_000n);
  });

  it("rounds half up to the kobo", () => {
    // $14.58 at 1,538.40 = 22,429.872 naira -> 22,429.87
    expect(nairaFor(1458n, rate)).toBe(2_242_987n);
    // 1 cent at 1,538.50 = 15.385 naira -> 15.39
    expect(nairaFor(1n, 153_850n)).toBe(1539n);
  });

  it("refuses a negative amount or a non-positive rate", () => {
    expect(() => nairaFor(-1n, rate)).toThrow(RangeError);
    expect(() => nairaFor(1n, 0n)).toThrow(RangeError);
  });
});
