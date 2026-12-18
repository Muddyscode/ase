import { describe, expect, it } from "vitest";
import { centsFromUsd, compact, percentUsed, usd, usdInput, when } from "./format";

describe("usd", () => {
  it("reads cents as dollars", () => {
    expect(usd("0")).toBe("$0.00");
    expect(usd("327")).toBe("$3.27");
    expect(usd("1000000")).toBe("$10,000.00");
    expect(usd("x")).toBe("$0.00");
  });
});

describe("centsFromUsd", () => {
  it.each([
    ["10", 1000n],
    ["$12.5", 1250n],
    ["1,000.05", 100005n],
    ["10000", 1000000n],
    ["10000.01", null],
    ["-1", null],
    ["1.234", null],
    ["ten", null],
  ])("%s is %s", (text, want) => {
    expect(centsFromUsd(text)).toBe(want);
  });
});

describe("usdInput", () => {
  it("writes whole dollars without cents", () => {
    expect(usdInput("1000")).toBe("10");
    expect(usdInput("1250")).toBe("12.50");
  });
});

describe("percentUsed", () => {
  it("stays between 0 and 100", () => {
    expect(percentUsed("50", "100")).toBe(50);
    expect(percentUsed("500", "100")).toBe(100);
    expect(percentUsed("0", "0")).toBe(0);
    expect(percentUsed("1", "0")).toBe(100);
  });
});

describe("compact", () => {
  it("shortens big counts", () => {
    expect(compact(812)).toBe("812");
    expect(compact(52_300)).toBe("52.3k");
    expect(compact(1_200_000)).toBe("1.2M");
  });
});

describe("when", () => {
  it("shows Lagos time", () => {
    expect(when("2026-12-18T13:05:00Z")).toBe("18 Dec 2026, 14:05");
    expect(when(null)).toBe("never");
  });
});
