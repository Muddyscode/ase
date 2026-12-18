import { describe, expect, it } from "vitest";
import {
  count,
  leftUntil,
  paidInNaira,
  payments,
  shares,
  stageOf,
  totals,
  windowWords,
} from "./format";

const ngn = (minor: string, n = 1) => ({
  currency: "NGN" as const,
  count: n,
  total: { minor, currency: "NGN" as const },
});
const usd = (minor: string, n = 1) => ({
  currency: "USD" as const,
  count: n,
  total: { minor, currency: "USD" as const },
});

describe("paidInNaira", () => {
  it("adds naira payments and the locked naira value of dollar ones", () => {
    const r = paidInNaira([
      { ...ngn("500000"), nairaValue: { minor: "500000", currency: "NGN" } },
      { ...usd("15000"), nairaValue: { minor: "23076000", currency: "NGN" } },
    ]);
    expect(r).toEqual({ minor: 23576000n, complete: true });
  });

  it("says the figure is short when a dollar payment has no locked price", () => {
    const r = paidInNaira([{ ...usd("15000"), nairaValue: null }]);
    expect(r).toEqual({ minor: 0n, complete: false });
  });
});

describe("words", () => {
  it("counts payments across currencies", () => {
    expect(count([ngn("100", 2), usd("100", 3)])).toBe(5);
    expect(payments(1)).toBe("1 payment");
    expect(payments(4)).toBe("4 payments");
  });

  it("reads totals naira first, and nothing when empty", () => {
    expect(totals([ngn("1200000"), usd("15000")])).toBe("₦12,000.00 and $150.00");
    expect(totals([])).toBe("nothing");
  });

  it("names the window", () => {
    expect(windowWords("2026-12-01", "2026-12-31")).toBe("1 to 31 Dec");
    expect(windowWords("2026-12-29", "2027-01-04")).toBe("29 Dec to 4 Jan");
  });

  it("counts down to the expiry", () => {
    const now = Date.parse("2026-12-18T10:00:00Z");
    expect(leftUntil("2026-12-18T13:20:00Z", now)).toBe("3h 20m left");
    expect(leftUntil("2026-12-18T10:45:00Z", now)).toBe("45m left");
    expect(leftUntil("2026-12-18T09:00:00Z", now)).toBe("expiring now");
  });
});

describe("shares", () => {
  it("adds up to 100 and keeps a sliver for small stages", () => {
    const s = shares([1, 98, 1]);
    expect(s.reduce((a, b) => a + b, 0)).toBe(100);
    expect(s[0]).toBeGreaterThanOrEqual(3);
    expect(shares([0, 0, 0])).toEqual([0, 0, 0]);
    expect(shares([0, 2, 0])).toEqual([0, 100, 0]);
  });
});

describe("stageOf", () => {
  it("puts every status in one stage", () => {
    expect(stageOf("settled")).toBe("paid");
    expect(stageOf("awaiting_approval")).toBe("waiting");
    expect(stageOf("needs_attention")).toBe("attention");
    expect(stageOf("card_issued")).toBe("moving");
    expect(stageOf("voided")).toBe("stopped");
  });
});
