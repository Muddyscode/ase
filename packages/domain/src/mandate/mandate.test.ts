import { describe, expect, it } from "vitest";
import { AGENT, lagos, mandate, ngn, usd, WS } from "../test-support/fixtures";
import { MandateId } from "./ids";
import {
  createMandate,
  InvalidMandateError,
  isMandateActive,
  reviseMandate,
  revokeMandate,
} from "./mandate";
import { merchantAllowed, normaliseMerchant } from "./merchant";

/** The field named in the InvalidMandateError, or "no error". */
function failingField(overrides: Record<string, unknown>): string {
  try {
    mandate(overrides);
    return "no error";
  } catch (error) {
    if (error instanceof InvalidMandateError) return error.field;
    throw error;
  }
}

describe("createMandate", () => {
  it("accepts the typical mandate and freezes it", () => {
    const m = mandate();
    expect(m.version).toBe(1);
    expect(Object.isFrozen(m)).toBe(true);
    expect(Object.isFrozen(m.payees.card?.merchants)).toBe(true);
  });

  it("trims the purpose and normalises merchants", () => {
    const m = mandate({
      purpose: "  Hosting  ",
      payees: { card: { mode: "allow", merchants: [" WWW.Vercel.com. ", "vercel.com"] } },
    });
    expect(m.purpose).toBe("Hosting");
    expect(m.payees.card?.merchants).toEqual(["vercel.com"]);
  });

  it("allows an empty deny list (any merchant) and no time window", () => {
    const m = mandate({ payees: { card: { mode: "deny", merchants: [] } }, timeWindow: null });
    expect(m.payees.card?.mode).toBe("deny");
    expect(m.timeWindow).toBeNull();
  });

  it("allows a zero approval threshold (every payment reviewed)", () => {
    expect(mandate({ approvalThreshold: usd(0n) }).approvalThreshold.isZero()).toBe(true);
  });

  it("allows limits exactly at their bounds", () => {
    const m = mandate({
      singlePaymentCap: usd(50_000n),
      approvalThreshold: usd(50_000n),
      maxRequestsPerHour: 10_000,
    });
    expect(m.singlePaymentCap.equals(m.periodBudget)).toBe(true);
  });

  const invalid: Array<[string, string, Record<string, unknown>]> = [
    ["empty id", "id", { id: "" }],
    ["blank agent id", "agentId", { agentId: "  " }],
    ["missing workspace id", "workspaceId", { workspaceId: undefined }],
    ["version 0", "version", { version: 0 }],
    ["fractional version", "version", { version: 1.5 }],
    ["blank purpose", "purpose", { purpose: "   " }],
    ["purpose over 500 characters", "purpose", { purpose: "x".repeat(501) }],
    ["purpose not text", "purpose", { purpose: 42 }],
    ["unsupported currency", "currency", { currency: "GBP" }],
    ["unknown period", "period", { period: "year" }],
    ["budget in the wrong currency", "periodBudget", { periodBudget: ngn(50_000n) }],
    ["budget as a plain object", "periodBudget", { periodBudget: { minor: 1n, currency: "USD" } }],
    ["zero budget", "periodBudget", { periodBudget: usd(0n) }],
    ["zero cap", "singlePaymentCap", { singlePaymentCap: usd(0n) }],
    ["cap above budget", "singlePaymentCap", { singlePaymentCap: usd(50_001n) }],
    ["negative threshold", "approvalThreshold", { approvalThreshold: usd(-1n) }],
    ["threshold above cap", "approvalThreshold", { approvalThreshold: usd(10_001n) }],
    ["unknown merchant mode", "payees", { payees: { card: { mode: "maybe", merchants: [] } } }],
    ["empty allow list", "payees", { payees: { card: { mode: "allow", merchants: [] } } }],
    ["blank merchant", "payees", { payees: { card: { mode: "allow", merchants: ["www."] } } }],
    [
      "merchant with a port",
      "payees",
      { payees: { card: { mode: "allow", merchants: ["vercel.com:443"] } } },
    ],
    [
      "merchant with a leading hyphen label",
      "payees",
      { payees: { card: { mode: "deny", merchants: ["-bad.com"] } } },
    ],
    ["merchant not text", "payees", { payees: { card: { mode: "deny", merchants: [7] } } }],
    [
      "too many merchants",
      "payees",
      {
        payees: {
          card: { mode: "deny", merchants: Array.from({ length: 501 }, (_, i) => `m${i}.com`) },
        },
      },
    ],
    ["zero requests per hour", "maxRequestsPerHour", { maxRequestsPerHour: 0 }],
    ["10,001 requests per hour", "maxRequestsPerHour", { maxRequestsPerHour: 10_001 }],
    ["bad time window", "timeWindow", { timeWindow: { days: [9], startMinute: 0, endMinute: 60 } }],
    ["fractional activeFrom", "activeFrom", { activeFrom: 1.5 }],
    ["revoked before active", "revokedAt", { revokedAt: lagos(2026, 10, 1) }],
  ];

  it.each(invalid)("rejects %s", (_name, field, overrides) => {
    expect(failingField(overrides)).toBe(field);
  });

  it("carries the stable code invalid_mandate", () => {
    expect(() => mandate({ version: 0 })).toThrow(
      expect.objectContaining({ code: "invalid_mandate" }),
    );
  });
});

describe("mandate versions", () => {
  it("revising creates the next version and leaves the current one alone", () => {
    const v1 = mandate();
    const v2 = reviseMandate(
      v1,
      { periodBudget: usd(80_000n) },
      MandateId("mandate_2"),
      lagos(2026, 12, 3),
    );
    expect(v2.version).toBe(2);
    expect(v2.id).toBe("mandate_2");
    expect(v2.periodBudget.minor).toBe(80_000n);
    expect(v2.agentId).toBe(AGENT);
    expect(v2.workspaceId).toBe(WS);
    expect(v1.periodBudget.minor).toBe(50_000n);
    expect(v1.version).toBe(1);
  });

  it("validates the revision as a whole", () => {
    expect(() =>
      reviseMandate(mandate(), { periodBudget: usd(5_000n) }, MandateId("m2"), lagos(2026, 12, 3)),
    ).toThrow(InvalidMandateError); // cap $100 is now above the $50 budget
  });

  it("a revision of a revoked mandate starts unrevoked", () => {
    const revoked = revokeMandate(mandate(), lagos(2026, 12, 1));
    const next = reviseMandate(revoked, {}, MandateId("m2"), lagos(2026, 12, 2));
    expect(next.revokedAt).toBeNull();
  });

  it("revoking returns a revoked copy, and refuses to revoke twice", () => {
    const v1 = mandate();
    const revoked = revokeMandate(v1, lagos(2026, 12, 1));
    expect(revoked.revokedAt).toBe(lagos(2026, 12, 1));
    expect(v1.revokedAt).toBeNull();
    expect(() => revokeMandate(revoked, lagos(2026, 12, 2))).toThrow(InvalidMandateError);
  });

  it.each([
    ["before activeFrom", lagos(2026, 10, 31, 23, 59), null, false],
    ["at activeFrom", lagos(2026, 11, 1), null, true],
    ["just before revokedAt", lagos(2026, 12, 1, 9, 59), lagos(2026, 12, 1, 10), true],
    ["at revokedAt", lagos(2026, 12, 1, 10), lagos(2026, 12, 1, 10), false],
  ] as const)("isMandateActive %s", (_name, now, revokedAt, expected) => {
    expect(isMandateActive(mandate({ revokedAt }), now)).toBe(expected);
  });
});

describe("merchant rules", () => {
  it.each([
    ["  WWW.Vercel.COM. ", "vercel.com"],
    ["api.vercel.com", "api.vercel.com"],
    ["www.", ""],
  ])("normalises %j to %j", (raw, expected) => {
    expect(normaliseMerchant(raw)).toBe(expected);
  });

  const allow = { mode: "allow", merchants: ["vercel.com"] } as const;
  const deny = { mode: "deny", merchants: ["casino.example"] } as const;

  it.each([
    ["allow list, listed", allow, "Vercel.com", true],
    ["allow list, subdomain is not listed", allow, "api.vercel.com", false],
    ["allow list, look-alike suffix", allow, "evilvercel.com", false],
    ["deny list, listed", deny, "CASINO.example", false],
    ["deny list, anything else", deny, "vercel.com", true],
  ] as const)("%s", (_name, rule, merchant, expected) => {
    expect(merchantAllowed(rule, merchant)).toBe(expected);
  });

  it("createMandate keeps its input object untouched", () => {
    const input = { ...mandate(), purpose: "  spaced  " };
    createMandate(input);
    expect(input.purpose).toBe("  spaced  ");
  });
});
