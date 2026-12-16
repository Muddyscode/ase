import { instant, Money, sellMinorFor } from "@ase/domain";
import { describe, expect, it } from "vitest";
import { overPerPaymentLimit } from "./key-limits";

const NOW = instant(Date.UTC(2026, 11, 2, 11, 0));
const RATE = { rate: { rateMicro: 160_000_000_000n, asOf: NOW, source: "test" } };

describe("overPerPaymentLimit", () => {
  it("compares naira as it is", () => {
    expect(overPerPaymentLimit(5_000n, Money.of(5_000n, "NGN"), RATE, NOW)).toBeNull();
    expect(overPerPaymentLimit(5_000n, Money.of(5_001n, "NGN"), RATE, NOW)).toEqual({
      limitMinor: 5_000n,
      amountMinor: 5_001n,
    });
  });

  it("converts dollars at the rate, rounded up", () => {
    const naira = sellMinorFor(100n, RATE.rate.rateMicro);
    expect(overPerPaymentLimit(naira, Money.of(100n, "USD"), RATE, NOW)).toBeNull();
    expect(overPerPaymentLimit(naira - 1n, Money.of(100n, "USD"), RATE, NOW)).toEqual({
      limitMinor: naira - 1n,
      amountMinor: naira,
    });
  });

  it("leaves dollars to the engine when there is no usable rate", () => {
    expect(
      overPerPaymentLimit(1n, Money.of(100n, "USD"), { unavailable: "error" }, NOW),
    ).toBeNull();
  });

  it("has no say with no limit", () => {
    expect(overPerPaymentLimit(null, Money.of(9_999_999n, "NGN"), RATE, NOW)).toBeNull();
  });
});
