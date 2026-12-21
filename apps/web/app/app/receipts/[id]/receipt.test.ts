import { describe, expect, it } from "vitest";
import {
  EIGHT_CHECKS,
  eightChecks,
  paidAt,
  railWords,
  receiptNumber,
  receiptTime,
  sealWords,
  shortHash,
} from "./receipt";

describe("receiptNumber", () => {
  it("puts the month in Lagos time and the chain place, padded to four", () => {
    expect(receiptNumber("431", "2026-12-10T09:00:00.000Z")).toBe("AS-2612-0431");
  });
  it("uses Lagos's month when UTC is still the day before", () => {
    // 23:30 UTC on 30 November is 00:30 on 1 December in Lagos.
    expect(receiptNumber("7", "2026-11-30T23:30:00.000Z")).toBe("AS-2612-0007");
  });
  it("keeps a long place whole", () => {
    expect(receiptNumber("123456", "2026-01-05T12:00:00.000Z")).toBe("AS-2601-123456");
  });
  it("falls back to the place alone for a bad date", () => {
    expect(receiptNumber("9", "not a date")).toBe("AS-0009");
  });
});

describe("eightChecks", () => {
  const check = (rule: string, outcome: "pass" | "review" | "block") => ({
    rule,
    outcome,
    code: null,
    message: `${rule} said ${outcome}`,
    details: {},
  });

  it("reads the rules' own decision, in the engine's order, and ignores a person's", () => {
    const shown = eightChecks({
      decisions: [
        {
          outcome: "review",
          decidedBy: "engine",
          reason: null,
          decidedAt: "2026-12-10T09:00:00.000Z",
          checks: [
            check("approval_threshold", "review"),
            check("agent_active", "pass"),
            check("fx_rate", "pass"),
          ],
        },
        {
          outcome: "approve",
          decidedBy: "5b7f2a64-1c1e-4b4a-9c55-0d2f7a1c9e11",
          reason: null,
          decidedAt: "2026-12-10T09:05:00.000Z",
          checks: [check("mandate_active", "block")],
        },
      ],
    });
    expect(shown.map((c) => c.rule)).toEqual(EIGHT_CHECKS.map(([r]) => r));
    expect(shown[0]).toMatchObject({ rule: "agent_active", state: "pass" });
    expect(shown[1]).toMatchObject({ rule: "mandate_active", state: "missing", message: null });
    expect(shown[7]).toMatchObject({ rule: "approval_threshold", state: "review" });
  });

  it("says every check is missing when there is no decision yet", () => {
    expect(eightChecks({ decisions: [] }).every((c) => c.state === "missing")).toBe(true);
  });
});

describe("the small words", () => {
  it("shortens a hash to its ends", () => {
    expect(shortHash("3b9e" + "0".repeat(56) + "71c0")).toBe("3b9e…71c0");
    expect(shortHash("abc")).toBe("abc");
  });

  it("writes Lagos time with WAT", () => {
    expect(receiptTime("2026-12-21T13:05:00.000Z")).toBe("21 Dec 2026, 14:05 WAT");
  });

  it("takes the last attempt that succeeded", () => {
    expect(
      paidAt({
        attempts: [
          {
            attemptNo: 1,
            provider: "moniepoint",
            status: "failed",
            at: "2026-12-21T10:00:00.000Z",
          },
          {
            attemptNo: 2,
            provider: "moniepoint",
            status: "succeeded",
            at: "2026-12-21T10:01:00.000Z",
          },
        ],
      }),
    ).toBe("2026-12-21T10:01:00.000Z");
    expect(paidAt({ attempts: [] })).toBeNull();
  });

  it("names the rail, the provider and the sandbox", () => {
    expect(railWords("transfer", "moniepoint", "sandbox")).toBe(
      "Bank transfer through Moniepoint, sandbox",
    );
    expect(railWords("card", null, "live")).toBe("Card");
  });

  it("says whether the seal holds", () => {
    expect(sealWords({ ok: true, entries: 1, problem: null })).toEqual({
      holds: true,
      text: "The seal holds: 1 entry, every hash, link and signature checked.",
    });
    expect(
      sealWords({ ok: false, entries: null, problem: { detail: "Entry 4 was changed." } }),
    ).toEqual({ holds: false, text: "The seal does not hold. Entry 4 was changed." });
  });
});
