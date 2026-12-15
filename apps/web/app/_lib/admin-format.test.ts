import { describe, expect, it } from "vitest";
import { compact, microFromUsd, percentUsed, usdFromMicro, usdInput } from "./admin-format";

describe("usdFromMicro", () => {
  it.each([
    [0, "$0.00"],
    [-5, "$0.00"],
    [70, "under $0.01"],
    [4_999, "under $0.01"],
    [5_000, "$0.01"],
    [3_270_000, "$3.27"],
    [10_000_000, "$10.00"],
    [10_000_000_000, "$10,000.00"],
  ])("%d micro-dollars reads %s", (micro, words) => {
    expect(usdFromMicro(micro)).toBe(words);
  });
});

describe("microFromUsd", () => {
  it.each([
    ["10", 10_000_000],
    ["$10", 10_000_000],
    ["10.5", 10_500_000],
    ["10.05", 10_050_000],
    [" 1,000 ", 1_000_000_000],
    ["0", 0],
  ])("%s is %d micro-dollars", (text, micro) => {
    expect(microFromUsd(text)).toBe(micro);
  });

  it.each(["", "ten", "-1", "10.555", "1e3", "123456"])("refuses %s", (text) => {
    expect(microFromUsd(text)).toBeNull();
  });
});

describe("usdInput", () => {
  it("writes whole dollars without cents", () => {
    expect(usdInput(10_000_000)).toBe("10");
    expect(usdInput(12_500_000)).toBe("12.50");
  });
});

describe("percentUsed and compact", () => {
  it("caps the bar between 0 and 100", () => {
    expect(percentUsed(5_000_000, 10_000_000)).toBe(50);
    expect(percentUsed(20_000_000, 10_000_000)).toBe(100);
    expect(percentUsed(0, 0)).toBe(0);
    expect(percentUsed(1, 0)).toBe(100);
  });

  it("shortens big counts", () => {
    expect(compact(812)).toBe("812");
    expect(compact(52_300)).toBe("52.3k");
    expect(compact(2_000_000)).toBe("2M");
  });
});
