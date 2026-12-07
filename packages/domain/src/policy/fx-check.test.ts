import { describe, expect, it } from "vitest";
import { Money } from "../money/money";
import { instant } from "../time/instant";
import { quoteFor } from "../fx/fx";
import { fxOutcome, fxRateCheck } from "./fx-check";

const NOW = instant(1_800_000_000_000);
const quote = quoteFor(
  Money.of(2_000n, "USD"),
  { rateMicro: 160_000_000_000n, asOf: NOW, source: "mock" },
  NOW,
);

describe("fxRateCheck", () => {
  it("passes when no exchange is needed, or when not checked", () => {
    expect(fxRateCheck({ kind: "not_needed" })).toMatchObject({
      rule: "fx_rate",
      outcome: "pass",
      code: null,
      details: { needed: false },
    });
    expect(fxRateCheck({ kind: "skipped" }).details).toEqual({ checked: false });
  });

  it("passes with the rate and the naira cost when quoted", () => {
    const check = fxRateCheck({ kind: "quoted", quote });
    expect(check.outcome).toBe("pass");
    expect(check.message).toBe("At 1600.00000000 NGN per dollar this costs 32000.00 NGN.");
    expect(check.details).toEqual({
      rate_micro: "160000000000",
      sell_minor: "3200000",
      source: "mock",
    });
  });

  it("reviews, never blocks, when there is no rate or it moved", () => {
    const none = fxRateCheck({ kind: "unavailable", reason: "timeout" });
    expect(none).toMatchObject({ outcome: "review", code: "fx_rate_unavailable" });
    const moved = fxRateCheck({
      kind: "moved",
      referenceRateMicro: 150_000_000_000n,
      quote,
      toleranceBps: 200,
    });
    expect(moved).toMatchObject({ outcome: "review", code: "fx_rate_moved" });
    expect(moved.details).toMatchObject({
      reference_rate_micro: "150000000000",
      tolerance_bps: 200,
    });
    expect(fxOutcome(none)).toBe("review");
    expect(fxOutcome(moved)).toBe("review");
  });
});
