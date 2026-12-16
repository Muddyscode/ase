import type { WorkspaceId } from "@ase/domain";
import { describe, expect, it } from "vitest";
import { noChargeBilling } from "./no-charge-billing";

describe("noChargeBilling", () => {
  it("issues every invoice with no reference, and the same way twice", async () => {
    const invoice = {
      invoiceId: "0b7d1c56-6a59-4b5e-9a1a-2d7c43f0a111",
      workspaceId: "7c9e6679-7425-40de-944b-e07fc1f90ae7" as WorkspaceId,
      period: "2026-11-01",
      totalMinor: 1_505_000n,
      currency: "NGN" as const,
    };
    expect(await noChargeBilling.issue(invoice)).toEqual({ kind: "issued", externalRef: null });
    expect(await noChargeBilling.issue(invoice)).toEqual({ kind: "issued", externalRef: null });
  });
});
