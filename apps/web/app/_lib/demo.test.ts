import { describe, expect, it } from "vitest";
import { MANDATE_SLOTS, NIGHT_OF_DECLINES, RECEIPTS } from "./demo.js";

const naira = (s: string): number => Number(s.replace(/[^\d]/g, ""));
const slot = (key: string) => MANDATE_SLOTS.find((s) => s.key === key)?.options ?? [];

describe("demo data", () => {
  it("never asks for approval above the budget, in any combination", () => {
    const smallestBudget = Math.min(...slot("limit").map(naira));
    for (const ask of slot("ask")) expect(naira(ask)).toBeLessThanOrEqual(smallestBudget);
  });

  it("gives every receipt a unique id and seal", () => {
    expect(new Set(RECEIPTS.map((r) => r.id)).size).toBe(RECEIPTS.length);
    expect(new Set(RECEIPTS.map((r) => r.seal)).size).toBe(RECEIPTS.length);
  });

  it("keeps amounts positive and dollar cards on the card rail", () => {
    for (const r of RECEIPTS) {
      expect(r.minor).toBeGreaterThan(0n);
      if (r.currency === "USD") expect(r.rail).toBe("card");
    }
    for (const d of NIGHT_OF_DECLINES) expect(d.cents).toBeGreaterThan(0n);
  });
});
