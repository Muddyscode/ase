/**
 * The plan and invoices (ADR 0018, 4.8). Owners and finance viewers see
 * them (rule 5); everyone else is refused before the database is read.
 */
import type { Member } from "../member/ports";
import type { BillingStore, InvoiceRecord, PlanRecord } from "./ports";

export const INVOICES_PAGE_MAX = 50;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const forbidden = { kind: "forbidden" } as const;
type Forbidden = typeof forbidden;

const seesBilling = (m: Member) => m.role === "owner" || m.role === "finance_viewer";

export type PlanOutcome =
  | Forbidden
  /** Nobody has said yet who the workspace is for, so it has no plan. */
  | { readonly kind: "no_audience" }
  | { readonly kind: "plan"; readonly plan: PlanRecord };

export function getWorkspacePlan(store: BillingStore) {
  return async (member: Member): Promise<PlanOutcome> => {
    if (!seesBilling(member)) return forbidden;
    return store.inWorkspace(member.workspaceId, async (tx) => {
      const audience = await tx.audience();
      if (audience === null) return { kind: "no_audience" } as const;
      const plan = await tx.plan(audience);
      // 0026 seeds all three plans and forbids deleting one.
      if (plan === null) throw new Error(`no plan for the ${audience} audience`);
      return { kind: "plan", plan } as const;
    });
  };
}

export type InvoicesOutcome =
  | Forbidden
  | {
      readonly kind: "page";
      readonly items: readonly InvoiceRecord[];
      /** The period of the last item when another page exists. */
      readonly next: string | null;
    };

export function listWorkspaceInvoices(store: BillingStore) {
  return async (member: Member, before: string | null, limit: number): Promise<InvoicesOutcome> => {
    if (!seesBilling(member)) return forbidden;
    const size = Math.min(Math.max(Math.trunc(limit), 1), INVOICES_PAGE_MAX);
    return store.inWorkspace(member.workspaceId, async (tx) => {
      // One extra row says whether another page exists.
      const rows = await tx.invoices(before, size + 1);
      const items = rows.slice(0, size);
      const last = items.at(-1);
      return {
        kind: "page",
        items,
        next: rows.length > size && last !== undefined ? last.period : null,
      } as const;
    });
  };
}

export type InvoiceOutcome =
  | Forbidden
  | { readonly kind: "not_found" }
  | { readonly kind: "invoice"; readonly invoice: InvoiceRecord };

export function getWorkspaceInvoice(store: BillingStore) {
  return async (member: Member, id: string): Promise<InvoiceOutcome> => {
    if (!seesBilling(member)) return forbidden;
    // A malformed id can't name an invoice; it answers like a missing one.
    if (!UUID.test(id)) return { kind: "not_found" };
    return store.inWorkspace(member.workspaceId, async (tx) => {
      const invoice = await tx.invoice(id.toLowerCase());
      return invoice === null
        ? ({ kind: "not_found" } as const)
        : ({ kind: "invoice", invoice } as const);
    });
  };
}
