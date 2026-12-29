import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { ngn, usd } from "../test-support/fixtures";
import { evaluateAnomalies, skippedAnomalies, twiceMedianMinor, ANOMALY_CHECKS } from "./anomaly";
import { InvalidPolicyInputError } from "./hard-rules";

const run = (amount: bigint, prior: bigint[], duplicates = 0) =>
  evaluateAnomalies({
    amount: usd(amount),
    priorAmounts: prior.map(usd),
    duplicatesInWindow: duplicates,
  });

describe("twiceMedianMinor", () => {
  it("odd count: twice the middle", () => {
    expect(twiceMedianMinor([5n, 1n, 3n])).toBe(6n);
  });
  it("even count: the sum of the two middles, with no rounding", () => {
    expect(twiceMedianMinor([1n, 2n, 4n, 100n])).toBe(6n);
    expect(twiceMedianMinor([1n, 2n])).toBe(3n);
  });
  it("refuses an empty list", () => {
    expect(() => twiceMedianMinor([])).toThrow(InvalidPolicyInputError);
  });
});

describe("evaluateAnomalies", () => {
  it("always returns the three checks in order", () => {
    expect(run(100n, []).checks.map((c) => c.rule)).toEqual(ANOMALY_CHECKS);
  });

  it("first payment to a target goes to review", () => {
    const r = run(100n, []);
    expect(r.outcome).toBe("review");
    expect(r.checks[2]).toMatchObject({ outcome: "review", code: "first_payment_to_target" });
    expect(r.checks[0]?.outcome).toBe("pass"); // too few to compare
  });

  it("with fewer than three earlier payments the amount is not judged", () => {
    expect(run(1_000_000n, [100n, 100n]).checks[0]?.outcome).toBe("pass");
  });

  it("exactly twice the median passes; one unit more is review", () => {
    expect(run(200n, [100n, 100n, 100n]).outcome).toBe("approve");
    const r = run(201n, [100n, 100n, 100n]);
    expect(r.outcome).toBe("review");
    expect(r.checks[0]?.code).toBe("amount_unusual");
  });

  it("uses the true median for an even count (100 and 101 give 201)", () => {
    expect(run(201n, [100n, 101n, 1n, 500n]).checks[0]?.outcome).toBe("pass");
    expect(run(202n, [100n, 101n, 1n, 500n]).checks[0]?.outcome).toBe("review");
  });

  it("a same-amount request in the window is a possible duplicate", () => {
    const r = run(100n, [100n, 100n, 100n], 1);
    expect(r.outcome).toBe("review");
    expect(r.checks[1]).toMatchObject({ code: "possible_duplicate", details: { matches: 1 } });
  });

  it("an ordinary repeat payment passes everything", () => {
    const r = run(120n, [100n, 110n, 90n]);
    expect(r.outcome).toBe("approve");
    expect(r.checks.every((c) => c.outcome === "pass")).toBe(true);
  });

  it.each([
    ["a negative duplicate count", { amount: usd(1n), priorAmounts: [], duplicatesInWindow: -1 }],
    [
      "a fractional duplicate count",
      { amount: usd(1n), priorAmounts: [], duplicatesInWindow: 0.5 },
    ],
    ["another currency", { amount: usd(1n), priorAmounts: [ngn(1n)], duplicatesInWindow: 0 }],
    [
      "too many earlier amounts",
      {
        amount: usd(1n),
        priorAmounts: Array.from({ length: 51 }, () => usd(1n)),
        duplicatesInWindow: 0,
      },
    ],
  ])("refuses caller bugs: %s", (_name, bad) => {
    expect(() => evaluateAnomalies(bad)).toThrow(InvalidPolicyInputError);
  });

  it("never blocks", () => {
    fc.assert(
      fc.property(
        fc.bigInt({ min: 1n, max: 10n ** 12n }),
        fc.array(fc.bigInt({ min: 1n, max: 10n ** 12n }), { maxLength: 50 }),
        fc.nat(5),
        (amount, prior, dup) => {
          const r = run(amount, prior, dup);
          expect(r.outcome).not.toBe("block");
          expect(r.checks.every((c) => c.outcome !== "block")).toBe(true);
        },
      ),
    );
  });
});

it("skippedAnomalies passes all three and marks them unchecked", () => {
  const r = skippedAnomalies();
  expect(r.outcome).toBe("approve");
  expect(r.checks.map((c) => c.rule)).toEqual(ANOMALY_CHECKS);
  expect(r.checks.every((c) => c.outcome === "pass" && c.details["checked"] === false)).toBe(true);
});

describe("a repeating payment approved at setup", () => {
  it("answers the first-payment check, and nothing else", () => {
    const first = evaluateAnomalies({
      amount: usd(5_000n),
      priorAmounts: [],
      duplicatesInWindow: 0,
      approvedAtSetup: true,
    });
    expect(first.outcome).toBe("approve");
    expect(first.checks[2]?.details).toEqual({ first_payment: true, approved_at_setup: true });

    const duplicate = evaluateAnomalies({
      amount: usd(5_000n),
      priorAmounts: [],
      duplicatesInWindow: 1,
      approvedAtSetup: true,
    });
    expect(duplicate.outcome).toBe("review");

    const spike = evaluateAnomalies({
      amount: usd(50_000n),
      priorAmounts: [usd(1_000n), usd(1_000n), usd(1_000n)],
      duplicatesInWindow: 0,
      approvedAtSetup: true,
    });
    expect(spike.checks[0]?.outcome).toBe("review");
  });
});

it("an amount an owner allowed for this one payment is not unusual (unit 68)", () => {
  const input = {
    amount: usd(1_000n),
    priorAmounts: [usd(100n), usd(100n), usd(100n)],
    duplicatesInWindow: 0,
  };
  expect(evaluateAnomalies(input).outcome).toBe("review");
  expect(evaluateAnomalies({ ...input, amountAllowed: true }).outcome).toBe("approve");
  // A second one minutes later still asks.
  expect(evaluateAnomalies({ ...input, amountAllowed: true, duplicatesInWindow: 1 }).outcome).toBe(
    "review",
  );
});
