import { RATE_DIVISOR, instant } from "@ase/domain";
import { describe, expect, it } from "vitest";
import { DEFAULT_MOCK_RATE_MICRO, mockFxProvider, parseNairaPerDollar } from "./mock-fx-provider";

describe("parseNairaPerDollar", () => {
  it.each([
    ["1600", 160_000_000_000n],
    ["1600.00", 160_000_000_000n],
    ["1538.4", 153_840_000_000n],
    ["0.00000001", 1n],
    [" 1450.12345678 ", 145_012_345_678n],
  ])("%s is %s", (text, micro) => {
    expect(parseNairaPerDollar(text)).toBe(micro);
  });

  it.each(["", "abc", "-1600", "1,600", "1600.123456789", "0", "0.00", "1e3", "99999999"])(
    "refuses %j",
    (text) => {
      expect(() => parseNairaPerDollar(text)).toThrow();
    },
  );

  it("agrees with the domain's scale: one dollar at the default costs N1,600.00", () => {
    // 100 cents x rate_micro / RATE_DIVISOR = kobo.
    expect((100n * DEFAULT_MOCK_RATE_MICRO) / RATE_DIVISOR).toBe(160_000n);
  });
});

describe("mockFxProvider", () => {
  it("answers its rate, stamped with the clock, from source 'mock'", async () => {
    const fx = mockFxProvider({ now: () => instant(42) });
    expect(await fx.rate(500)).toEqual({
      rateMicro: DEFAULT_MOCK_RATE_MICRO,
      asOf: 42,
      source: "mock",
    });
    fx.rateMicro = 1n;
    expect((await fx.rate(500)).rateMicro).toBe(1n);
    expect(fx.calls).toBe(2);
  });

  it("can be made to fail", async () => {
    const fx = mockFxProvider();
    fx.mode = "throw";
    await expect(fx.rate(500)).rejects.toThrow("down");
  });
});
