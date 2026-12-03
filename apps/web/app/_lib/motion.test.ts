import { describe, expect, it } from "vitest";
import { decayVelocity, typedText, typingDuration } from "./motion.js";

describe("typedText", () => {
  const text = "Keep our infrastructure paid.";

  it("shows nothing before typing starts", () => {
    expect(typedText(text, 0, 30)).toBe("");
  });

  it("shows one character per interval", () => {
    expect(typedText(text, 30, 30)).toBe("K");
    expect(typedText(text, 119, 30)).toBe("Kee");
  });

  it("never shows more than the full text", () => {
    expect(typedText(text, 1_000_000, 30)).toBe(text);
  });

  it("shows the full text at once when the interval is zero", () => {
    expect(typedText(text, 1, 0)).toBe(text);
  });
});

describe("typingDuration", () => {
  it("is length times the interval", () => {
    expect(typingDuration("abcd", 25)).toBe(100);
  });
});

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
