import { describe, expect, it } from "vitest";
import { ROUTES, USE_CASES } from "./stories.js";

describe("stories", () => {
  it("sends every globe payment somewhere real, with a positive amount", () => {
    for (const r of ROUTES) {
      expect(r.minor).toBeGreaterThan(0n);
      expect(Math.abs(r.to.lat)).toBeLessThan(90);
      expect(Math.abs(r.to.lon)).toBeLessThanOrEqual(180);
    }
    expect(ROUTES.some((r) => r.outcome === "blocked")).toBe(true);
  });

  it("keeps each business inside its monthly budget", () => {
    for (const u of USE_CASES) {
      expect(u.spentKobo).toBeLessThan(u.budgetKobo);
      expect(u.payments.length).toBe(4);
    }
  });
});
