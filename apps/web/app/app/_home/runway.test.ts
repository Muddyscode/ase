import { describe, expect, it } from "vitest";
import { dayWords, gaugeShare, monthsWords, paceWords, readMajor, typedWords } from "./runway";

const item = (over: Partial<Parameters<typeof paceWords>[0]> = {}) => ({
  balance: { minor: "15000000", currency: "NGN" as const },
  typedBy: { userId: "u1", name: "Ada" },
  typedAt: "2026-12-18T23:30:00.000Z",
  stale: false,
  runway: { monthly: { minor: "7500000", currency: "NGN" as const }, basisDays: 90, months: 2 },
  ...over,
});

describe("readMajor", () => {
  it("reads what people type", () => {
    expect(readMajor("1,500,000")).toBe(150_000_000n);
    expect(readMajor("₦1 500 000.5")).toBe(150_000_050n);
    expect(readMajor("$12.34")).toBe(1_234n);
    expect(readMajor("0")).toBe(0n);
  });

  it("refuses what isn't a plain amount", () => {
    for (const bad of ["", "-5", "1.234", "abc", "1e6", "10000000000001"]) {
      expect(readMajor(bad)).toBeNull();
    }
  });
});

describe("runway words", () => {
  it("names the months", () => {
    expect(monthsWords(null)).toBeNull();
    expect(monthsWords(0.4)).toBe("less than a month");
    expect(monthsWords(1)).toBe("1 month");
    expect(monthsWords(4.2)).toBe("4.2 months");
  });

  it("dates in Lagos time and says you for the reader", () => {
    expect(dayWords("2026-12-18T23:30:00.000Z")).toBe("19 Dec");
    expect(typedWords(item(), "u1")).toBe("Typed by you on 19 Dec");
    expect(typedWords(item(), "u2")).toBe("Typed by Ada on 19 Dec");
  });

  it("says the pace, or that there is none yet", () => {
    expect(paceWords(item())).toBe("About ₦75,000.00 a month, paid over the last 90 days.");
    const none = item({
      runway: { monthly: { minor: "0", currency: "NGN" }, basisDays: 90, months: null },
    });
    expect(paceWords(none)).toContain("no pace to measure yet");
  });

  it("fills the gauge up to a year", () => {
    expect(gaugeShare(null)).toBe(0);
    expect(gaugeShare(6)).toBe(0.5);
    expect(gaugeShare(30)).toBe(1);
  });
});
