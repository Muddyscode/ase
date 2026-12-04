import { describe, expect, it } from "vitest";
import { decayVelocity } from "./motion.js";

describe("decayVelocity", () => {
  it("slows down every frame and keeps its direction", () => {
    const v = decayVelocity(-2, 16);
    expect(v).toBeLessThan(0);
    expect(Math.abs(v)).toBeLessThan(2);
  });

  it("stops once the movement is too small to see", () => {
    expect(decayVelocity(0.01, 16)).toBe(0);
  });

  it("decays more over a longer frame", () => {
    expect(Math.abs(decayVelocity(2, 32))).toBeLessThan(Math.abs(decayVelocity(2, 16)));
  });
});
