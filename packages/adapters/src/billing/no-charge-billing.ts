/**
 * The BillingProvider placeholder (ADR 0016, rule 38): it takes every
 * invoice and charges nothing, so invoices can be issued and shown before
 * Bachs is wired in. It never moves money and has no reference to give.
 */
import type { BillingProvider } from "@ase/application";

export const noChargeBilling: BillingProvider = {
  issue() {
    return Promise.resolve({ kind: "issued", externalRef: null });
  },
};
