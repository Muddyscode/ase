import { describe, expect, it } from "vitest";
import { holdWords, minorToTyped, typedToMinor, zonesWith } from "./amounts";

describe("typedToMinor", () => {
  it("reads whole amounts with commas and a symbol", () => {
    expect(typedToMinor("1,000")).toBe("100000");
    expect(typedToMinor("₦5,000,000")).toBe("500000000");
    expect(typedToMinor(" $200 ")).toBe("20000");
  });
  it("reads one or two decimals", () => {
    expect(typedToMinor("250000.5")).toBe("25000050");
    expect(typedToMinor("0.07")).toBe("7");
  });
  it("keeps zero, which sends every payment to a person", () => {
    expect(typedToMinor("0")).toBe("0");
  });
  it("refuses what isn't an amount", () => {
    for (const bad of ["", "-5", "1.234", "1e5", "ten", "1.", ".5", "12345678901234567"]) {
      expect(typedToMinor(bad)).toBeNull();
    }
  });
});

describe("minorToTyped", () => {
  it("is the way back", () => {
    expect(minorToTyped("100000")).toBe("1,000");
    expect(minorToTyped("25000050")).toBe("250,000.50");
    expect(minorToTyped("0")).toBe("0");
    expect(minorToTyped("x")).toBe("");
  });
  it("round-trips", () => {
    for (const m of ["1", "99", "100", "123456789", "500000000"]) {
      expect(typedToMinor(minorToTyped(m))).toBe(m);
    }
  });
});

describe("zones and hours", () => {
  it("adds the workspace's own zone when it isn't listed", () => {
    expect(zonesWith("Africa/Lagos")[0]).toBe("Africa/Lagos");
    expect(zonesWith("Asia/Tokyo")[0]).toBe("Asia/Tokyo");
  });
  it("words the hold", () => {
    expect(holdWords(24)).toBe("24 hours");
    expect(holdWords(48)).toBe("2 days");
    expect(holdWords(30)).toBe("30 hours");
    expect(holdWords(168)).toBe("7 days");
  });
});
