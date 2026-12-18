import { WorkspaceId, instant } from "@ase/domain";
import { describe, expect, it } from "vitest";
import type { MemberRole, Member } from "../member/ports";
import type { Audience } from "../workspace/ports";
import { getWorkspaceInvoice, getWorkspacePlan, listWorkspaceInvoices } from "./billing";
import type { BillingStore, InvoiceRecord, PlanRecord } from "./ports";

const WS = WorkspaceId("00000000-0000-4000-8000-000000000001");
const as = (role: MemberRole): Member => ({ userId: "u1", workspaceId: WS, role });

const PLANS: Record<Audience, PlanRecord> = {
  household: { audience: "household", monthlyPriceMinor: 0n, perPaymentFeeMinor: 5000n },
  founder: { audience: "founder", monthlyPriceMinor: 1_500_000n, perPaymentFeeMinor: 5000n },
  business: { audience: "business", monthlyPriceMinor: 4_500_000n, perPaymentFeeMinor: 5000n },
};

const invoice = (month: number): InvoiceRecord => ({
  id: `00000000-0000-4000-8000-0000000000${String(month).padStart(2, "0")}`,
  period: `2026-${String(month).padStart(2, "0")}-01`,
  audience: "founder",
  monthlyPriceMinor: 1_500_000n,
  perPaymentFeeMinor: 5000n,
  settledPayments: month,
  feesMinor: BigInt(month) * 5000n,
  totalMinor: 1_500_000n + BigInt(month) * 5000n,
  status: "issued",
  issuedAt: instant(Date.UTC(2026, month, 1)),
  paidAt: null,
});

function world(audience: Audience | null, rows: InvoiceRecord[]) {
  let reads = 0;
  const store: BillingStore = {
    inWorkspace: (_ws, fn) => {
      reads += 1;
      return fn({
        audience: () => Promise.resolve(audience),
        plan: (a) => Promise.resolve(PLANS[a]),
        invoices: (before, limit) =>
          Promise.resolve(
            [...rows]
              .sort((a, b) => (a.period < b.period ? 1 : -1))
              .filter((r) => before === null || r.period < before)
              .slice(0, limit),
          ),
        invoice: (id) => Promise.resolve(rows.find((r) => r.id === id) ?? null),
      });
    },
  };
  return { store, reads: () => reads };
}

describe("plan and invoices", () => {
  it("refuses approvers, payers and developers before reading anything", async () => {
    const w = world("founder", [invoice(1)]);
    for (const role of ["approver", "payer", "developer"] as const) {
      expect(await getWorkspacePlan(w.store)(as(role))).toEqual({ kind: "forbidden" });
      expect(await listWorkspaceInvoices(w.store)(as(role), null, 10)).toEqual({
        kind: "forbidden",
      });
      expect(await getWorkspaceInvoice(w.store)(as(role), invoice(1).id)).toEqual({
        kind: "forbidden",
      });
    }
    expect(w.reads()).toBe(0);
  });

  it("answers the plan for the workspace's audience, or says none is chosen", async () => {
    expect(await getWorkspacePlan(world("household", []).store)(as("owner"))).toEqual({
      kind: "plan",
      plan: PLANS.household,
    });
    expect(await getWorkspacePlan(world(null, []).store)(as("finance_viewer"))).toEqual({
      kind: "no_audience",
    });
  });

  it("pages invoices newest month first", async () => {
    const w = world("founder", [1, 2, 3, 4, 5].map(invoice));
    const first = await listWorkspaceInvoices(w.store)(as("finance_viewer"), null, 2);
    expect(first).toMatchObject({ kind: "page", next: "2026-04-01" });
    if (first.kind !== "page") throw new Error("expected a page");
    expect(first.items.map((i) => i.period)).toEqual(["2026-05-01", "2026-04-01"]);
    const last = await listWorkspaceInvoices(w.store)(as("owner"), "2026-02-01", 2);
    expect(last).toMatchObject({ kind: "page", next: null });
    if (last.kind !== "page") throw new Error("expected a page");
    expect(last.items.map((i) => i.period)).toEqual(["2026-01-01"]);
  });

  it("finds one invoice by id, whatever its case", async () => {
    const w = world("founder", [invoice(7)]);
    expect(await getWorkspaceInvoice(w.store)(as("owner"), invoice(7).id.toUpperCase())).toEqual({
      kind: "invoice",
      invoice: invoice(7),
    });
    expect(await getWorkspaceInvoice(w.store)(as("owner"), invoice(8).id)).toEqual({
      kind: "not_found",
    });
    expect(await getWorkspaceInvoice(w.store)(as("owner"), "not-an-id")).toEqual({
      kind: "not_found",
    });
  });
});
