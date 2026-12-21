import { describe, expect, it } from "vitest";
import {
  centsFromUsd,
  compact,
  koboFromNaira,
  lastFour,
  money,
  monthCost,
  ngn,
  ngnInput,
  percentUsed,
  usd,
  usdInput,
  when,
} from "./format";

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

describe("naira", () => {
  it("reads kobo as naira and back", () => {
    expect(ngn("0")).toBe("₦0");
    expect(ngn("5000")).toBe("₦50");
    expect(ngn("1500000")).toBe("₦15,000");
    expect(ngn("5050")).toBe("₦50.50");
    expect(ngn("x")).toBe("₦0");
    expect(ngnInput("1500000")).toBe("15000");
    expect(ngnInput("5050")).toBe("50.50");
  });

  it.each([
    ["15,000", 1_500_000n],
    ["₦50", 5_000n],
    ["50.5", 5_050n],
    ["0", 0n],
    ["10000000", 1_000_000_000n],
    ["10000000.01", null],
    ["-5", null],
    ["1e3", null],
    ["", null],
    ["50.555", null],
  ])("reads %j as kobo", (text, kobo) => {
    expect(koboFromNaira(text)).toBe(kobo);
  });

  it("adds the fee per paid payment to the monthly price", () => {
    expect(monthCost("1500000", "5000", 100)).toBe("2000000");
    expect(monthCost("0", "5000", 0)).toBe("0");
    expect(monthCost("0", "5000", -3)).toBe("0");
  });
});

describe("money and lastFour", () => {
  it("writes each currency its own way", () => {
    expect(money("350000", "NGN")).toBe("₦3,500");
    expect(money("5000", "USD")).toBe("$50.00");
  });
  it("shows only the last 4 digits, and nothing for anything else", () => {
    expect(lastFour("4821")).toBe("•••• 4821");
    expect(lastFour(null)).toBe("");
    expect(lastFour("01234567")).toBe("");
  });
});
