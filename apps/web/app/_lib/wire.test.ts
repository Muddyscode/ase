import { describe, expect, it } from "vitest";
import { formatAmount, formatWhen, statusWords, timeLeft } from "./wire";

describe("wire formatting", () => {
  it("formats minor units from a string, with no float in between", () => {
    expect(formatAmount({ minor: "15000", currency: "USD" })).toBe("$150.00");
    expect(formatAmount({ minor: "999999999999999999", currency: "NGN" })).toBe(
      "₦9,999,999,999,999,999.99",
    );
  });

  it("names statuses in words", () => {
    expect(statusWords("awaiting_approval")).toBe("Waiting for you");
    expect(statusWords("settled")).toBe("Paid");
  });

  it("writes times in UTC so server and browser agree", () => {
    expect(formatWhen("2026-12-11T09:05:00.000Z")).toBe("11 Dec, 09:05 UTC");
  });

  it("counts down the 24 hours a person has to decide", () => {
    const created = "2026-12-11T00:00:00.000Z";
    const t0 = Date.parse(created);
    expect(timeLeft(created, t0 + 60_000)).toBe("23h 59m left");
    expect(timeLeft(created, t0 + 23.5 * 3_600_000)).toBe("30m left");
    expect(timeLeft(created, t0 + 25 * 3_600_000)).toBe("expiring now");
  });
});
