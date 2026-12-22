import { describe, expect, it } from "vitest";
import {
  centsToDollars,
  checkLimits,
  consentPath,
  dollarsToCents,
  isRequestId,
} from "./oauth-consent";
import { safeNext } from "./settings";

const ID = "0b5f6c1e-2a3d-4e5f-8a9b-0c1d2e3f4a5b";

describe("the consent screen's own checks", () => {
  it("reads amounts as people type them", () => {
    expect(dollarsToCents("100")).toBe(10_000n);
    expect(dollarsToCents("$1,250.5")).toBe(125_050n);
    expect(dollarsToCents(" 75.00 ")).toBe(7_500n);
    expect(dollarsToCents("0")).toBeNull();
    expect(dollarsToCents("-5")).toBeNull();
    expect(dollarsToCents("1.234")).toBeNull();
    expect(dollarsToCents("ten")).toBeNull();
    expect(centsToDollars(10_000n)).toBe("100");
    expect(centsToDollars(1_250n)).toBe("12.50");
  });

  it("keeps the budget under $10,000 and one payment under the budget", () => {
    expect(checkLimits("100", "50")).toEqual({ ok: true, budgetCents: 10_000n, capCents: 5_000n });
    expect(checkLimits("10000", "10000").ok).toBe(true);
    expect(checkLimits("10000.01", "50")).toMatchObject({ ok: false, field: "budget" });
    expect(checkLimits("", "50")).toMatchObject({ ok: false, field: "budget" });
    expect(checkLimits("100", "100.01")).toMatchObject({ ok: false, field: "cap" });
    expect(checkLimits("100", "")).toMatchObject({ ok: false, field: "cap" });
  });

  it("knows a request id, and signing in brings the person back to it", () => {
    expect(isRequestId(ID)).toBe(true);
    expect(isRequestId("not-an-id")).toBe(false);
    expect(isRequestId(null)).toBe(false);
    expect(safeNext(consentPath(ID))).toBe(consentPath(ID));
    expect(safeNext(`/oauth/consent?request=${ID}&next=//evil.test`)).toBe("/app");
    expect(safeNext("/oauth/consent")).toBe("/app");
    expect(safeNext("/oauth/consent?request=x")).toBe("/app");
  });
});
