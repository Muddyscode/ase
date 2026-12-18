import { describe, expect, it } from "vitest";
import { Money } from "../money/money";
import { InvalidLadderError, isTimeZone, ladderSettings } from "./ladder";

const good = {
  singleApproverMax: Money.of(500_000_000n, "NGN"),
  timezone: "Africa/Lagos",
  bankChangeHoldHours: 24,
};

describe("ladderSettings", () => {
  it("accepts a naira amount, a known zone and a hold of 24 to 168 hours", () => {
    expect(ladderSettings(good)).toEqual(good);
    expect(ladderSettings({ ...good, bankChangeHoldHours: 168 }).bankChangeHoldHours).toBe(168);
  });

  it("refuses dollars, an unknown zone and a hold out of range", () => {
    expect(() => ladderSettings({ ...good, singleApproverMax: Money.of(1n, "USD") })).toThrow(
      InvalidLadderError,
    );
    expect(() => ladderSettings({ ...good, timezone: "Mars/Olympus" })).toThrow(/timezone/);
    expect(() => ladderSettings({ ...good, bankChangeHoldHours: 23 })).toThrow(/bankChangeHold/);
    expect(() => ladderSettings({ ...good, bankChangeHoldHours: 24.5 })).toThrow(
      InvalidLadderError,
    );
  });
});

describe("isTimeZone", () => {
  it("knows IANA names and refuses empty or made-up ones", () => {
    expect(isTimeZone("Europe/London")).toBe(true);
    expect(isTimeZone("")).toBe(false);
    expect(isTimeZone("Nowhere/Town")).toBe(false);
  });
});
