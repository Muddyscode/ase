import { describe, expect, it } from "vitest";
import { naira, ruleSentence } from "./copy";

describe("naira", () => {
  it("reads kobo as whole naira with commas", () => {
    expect(naira("60000000")).toBe("₦600,000");
    expect(naira("100")).toBe("₦1");
  });

  it("is null for anything that is not an amount", () => {
    expect(naira("")).toBeNull();
    expect(naira("bad")).toBeNull();
    expect(naira("0")).toBeNull();
    expect(naira(undefined)).toBeNull();
  });
});

describe("ruleSentence", () => {
  it("waits for a power mode", () => {
    expect(ruleSentence("founder", {})).toBeNull();
  });

  it("asks every time without naming amounts", () => {
    expect(
      ruleSentence("founder", { powerMode: "ask_every_time", perPaymentCap: "60000000" }),
    ).toBe("Àṣẹ asks you before every payment.");
  });

  it("reads both caps back, by the day for a company", () => {
    expect(
      ruleSentence("business", {
        powerMode: "within_limits",
        perPaymentCap: "60000000",
        dailyCap: "150000000",
      }),
    ).toBe("Àṣẹ pays up to ₦600,000 a payment and ₦1,500,000 a day, and asks you above that.");
  });

  it("reads the week for a household", () => {
    expect(
      ruleSentence("household", {
        powerMode: "routine_bills",
        perPaymentCap: "2500000",
        weeklyCap: "10000000",
        dailyCap: "99900",
      }),
    ).toBe(
      "Àṣẹ pays bills it knows up to ₦25,000 a payment and ₦100,000 a week, and asks about anything new.",
    );
  });

  it("leaves out caps that are not set yet", () => {
    expect(ruleSentence("founder", { powerMode: "within_limits" })).toBe(
      "Àṣẹ pays within your caps, and asks you above that.",
    );
  });
});
