import { instant, Money, sellMinorFor } from "@ase/domain";
import { describe, expect, it } from "vitest";
import { lagosDayStart, overPerDayLimit, overPerPaymentLimit } from "./key-limits";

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

describe("lagosDayStart", () => {
  it("is 23:00 UTC the evening before", () => {
    expect(lagosDayStart(NOW)).toBe(Date.UTC(2026, 11, 1, 23, 0));
  });

  it("moves to the next day at midnight in Lagos, not in UTC", () => {
    const justBefore = instant(Date.UTC(2026, 11, 2, 22, 59, 59, 999));
    const midnight = instant(Date.UTC(2026, 11, 2, 23, 0));
    expect(lagosDayStart(justBefore)).toBe(Date.UTC(2026, 11, 1, 23, 0));
    expect(lagosDayStart(midnight)).toBe(midnight);
  });
});

describe("overPerDayLimit", () => {
  const none = { nairaMinor: 0n, unquotedUsdMinor: 0n };

  it("does nothing with no limit", () => {
    expect(overPerDayLimit(null, none, Money.of(10n ** 12n, "NGN"), RATE, NOW)).toBeNull();
  });

  it("adds today's naira to this payment", () => {
    const spent = { nairaMinor: 4_000n, unquotedUsdMinor: 0n };
    expect(overPerDayLimit(5_000n, spent, Money.of(1_000n, "NGN"), RATE, NOW)).toBeNull();
    expect(overPerDayLimit(5_000n, spent, Money.of(1_001n, "NGN"), RATE, NOW)).toEqual({
      limitMinor: 5_000n,
      amountMinor: 5_001n,
    });
  });

  it("prices today's unquoted dollars at the rate", () => {
    const spent = { nairaMinor: 0n, unquotedUsdMinor: 100n };
    const dollars = sellMinorFor(100n, RATE.rate.rateMicro);
    expect(overPerDayLimit(dollars + 1n, spent, Money.of(1n, "NGN"), RATE, NOW)).toBeNull();
    expect(overPerDayLimit(dollars, spent, Money.of(1n, "NGN"), RATE, NOW)).toEqual({
      limitMinor: dollars,
      amountMinor: dollars + 1n,
    });
  });

  it("with no usable rate, leaves unquoted dollars out and a dollar payment to the engine", () => {
    const spent = { nairaMinor: 4_000n, unquotedUsdMinor: 10n ** 9n };
    const down = { unavailable: "error" } as const;
    expect(overPerDayLimit(5_000n, spent, Money.of(1_000n, "NGN"), down, NOW)).toBeNull();
    expect(overPerDayLimit(1n, spent, Money.of(1n, "USD"), down, NOW)).toBeNull();
  });
});
