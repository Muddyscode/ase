/**
 * Ports for the plan and invoices a workspace sees (ADR 0018, 4.8;
 * migration 0026). Reading only: issuing goes through BillingProvider, and
 * there is no way to pay an invoice until Bachs is checked (rule 38).
 */
import type { Instant, WorkspaceId } from "@ase/domain";
import type { Audience } from "../workspace/ports";

export const INVOICE_STATUSES = ["draft", "issued", "paid", "void"] as const;
export type InvoiceStatus = (typeof INVOICE_STATUSES)[number];

/** Prices in kobo. Both may be zero: the household plan is free each month. */
export interface PlanRecord {
  readonly audience: Audience;
  readonly monthlyPriceMinor: bigint;
  readonly perPaymentFeeMinor: bigint;
}

/** One month's invoice, with the prices copied in when it was made. */
export interface InvoiceRecord {
  readonly id: string;
  /** The first day of the month billed, `YYYY-MM-01`. */
  readonly period: string;
  readonly audience: Audience;
  readonly monthlyPriceMinor: bigint;
  readonly perPaymentFeeMinor: bigint;
  readonly settledPayments: number;
  readonly feesMinor: bigint;
  readonly totalMinor: bigint;
  readonly status: InvoiceStatus;
  readonly issuedAt: Instant | null;
  readonly paidAt: Instant | null;
}

export interface BillingTransaction {
  /** The workspace's audience, or null when nobody has chosen one yet. */
  audience(): Promise<Audience | null>;
  plan(audience: Audience): Promise<PlanRecord | null>;
  /** Newest month first, strictly before `before` when it is given. */
  invoices(before: string | null, limit: number): Promise<readonly InvoiceRecord[]>;
  invoice(id: string): Promise<InvoiceRecord | null>;
}

export interface BillingStore {
  inWorkspace<T>(workspaceId: WorkspaceId, fn: (tx: BillingTransaction) => Promise<T>): Promise<T>;
}
