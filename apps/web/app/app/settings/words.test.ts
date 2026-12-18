import { describe, expect, it } from "vitest";
import { AUDIENCE_ORDER, AUDIENCE_WORDS, cleanName, monthName } from "./words";

describe("cleanName", () => {
  it("trims and folds spaces", () => {
    expect(cleanName("  Ledger   line \n")).toBe("Ledger line");
  });
  it("refuses empty and over 80 characters", () => {
    expect(cleanName("   ")).toBeNull();
    expect(cleanName("a".repeat(81))).toBeNull();
    expect(cleanName("a".repeat(80))).toBe("a".repeat(80));
  });
});

describe("monthName", () => {
  it("names the month of a period", () => {
    expect(monthName("2026-12-01")).toBe("December 2026");
    expect(monthName("2027-01-01")).toBe("January 2027");
  });
  it("leaves anything else as it came", () => {
    expect(monthName("2026-13-01")).toBe("2026-13-01");
    expect(monthName("soon")).toBe("soon");
  });
});

describe("audience words", () => {
  it("covers every audience once", () => {
    expect([...AUDIENCE_ORDER].sort()).toEqual(Object.keys(AUDIENCE_WORDS).sort());
  });
});
