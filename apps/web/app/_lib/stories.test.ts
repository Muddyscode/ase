import { describe, expect, it } from "vitest";
import { BUILT_FOR, NIGHT_WITH, NIGHT_WITHOUT, ROUTES, SCENARIOS } from "./stories.js";

describe("stories", () => {
  it("moves every globe payment between two real places, with a positive amount", () => {
    for (const r of ROUTES) {
      expect(r.minor).toBeGreaterThan(0n);
      for (const p of [r.from, r.to]) {
        expect(Math.abs(p.lat)).toBeLessThan(90);
        expect(Math.abs(p.lon)).toBeLessThanOrEqual(180);
      }
      expect(r.from).not.toEqual(r.to);
    }
    expect(ROUTES.some((r) => r.outcome === "blocked")).toBe(true);
  });

  it("labels every dollar payment as a sandbox demo", () => {
    for (const r of ROUTES) if (r.currency === "USD") expect(r.payee).toMatch(/sandbox demo/);
    for (const s of SCENARIOS)
      for (const p of s.payments) if (p.currency === "USD") expect(p.note).toMatch(/sandbox demo/i);
  });

  it("gives each scene a paid, an approved and a blocked payment", () => {
    for (const s of SCENARIOS) {
      const outcomes = new Set(s.payments.map((p) => p.outcome));
      expect([...outcomes].sort()).toEqual(["blocked", "sealed", "waited"]);
      expect(s.budgetKobo).toBeGreaterThan(0n);
    }
  });

  it("keeps the night timelines in order between 9 pm and 7 am", () => {
    for (const night of [NIGHT_WITHOUT, NIGHT_WITH]) {
      const ts = night.map((e) => e.t);
      expect(ts).toEqual([...ts].sort((a, b) => a - b));
      for (const t of ts) expect(t).toBeGreaterThanOrEqual(0);
      for (const t of ts) expect(t).toBeLessThanOrEqual(1);
    }
  });

  it("asks before the monthly budget on every Built for preset", () => {
    for (const b of BUILT_FOR)
      for (const s of b.spends) expect(s.askAboveKobo).toBeLessThan(s.monthlyKobo);
  });
});

describe("scenario summaries add up", () => {
  const naira = (kobo: bigint) => `₦${(kobo / 100n).toLocaleString("en-NG")}`;
  it("each summary's naira paid on its own matches the sealed naira payments", () => {
    for (const s of SCENARIOS) {
      const sealed = s.payments
        .filter((p) => p.outcome === "sealed" && p.currency === "NGN")
        .reduce((sum, p) => sum + p.minor, 0n);
      expect(s.summary, s.id).toContain(`${naira(sealed)}`);
    }
  });
});
