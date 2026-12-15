import { describe, expect, it } from "vitest";
import { decodeLand } from "./land.js";

const near = (lon: number, lat: number) => (p: { lon: number; lat: number }) =>
  Math.abs(p.lon - lon) < 1.6 && Math.abs(p.lat - lat) < 1.6;

describe("land dots", () => {
  const dots = decodeLand();

  it("decodes thousands of points, all on the earth", () => {
    expect(dots.length).toBeGreaterThan(5000);
    for (const p of dots) {
      expect(Math.abs(p.lat)).toBeLessThanOrEqual(90);
      expect(Math.abs(p.lon)).toBeLessThanOrEqual(180);
    }
  });

  it("has land in Nigeria and none in the middle of the Atlantic", () => {
    expect(dots.some(near(7.5, 9))).toBe(true); // central Nigeria
    expect(dots.some(near(-35, 30))).toBe(false); // mid-Atlantic
  });
});
