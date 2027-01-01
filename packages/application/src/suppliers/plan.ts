/** Which of a supplier's bills pay by themselves (rule 7), from what the store read. */
import {
  askAbove,
  planBills,
  supplierStanding,
  type LocalDay,
  type PlannedBill,
  type SupplierStanding,
} from "@ase/domain";
import type { BillRecord, PayingRules, SupplierRecord } from "./ports";

export const standingOf = (s: SupplierRecord): SupplierStanding =>
  supplierStanding({
    stopped: s.stoppedAt !== null,
    payeeId: s.payeeId,
    payeeRemoved: s.payeeRemoved,
    approvedPayeeId: s.terms?.payeeId ?? null,
  });

/** With no rules in force nothing is paid unasked. */
export const askAboveOf = (rules: PayingRules): bigint =>
  askAbove(rules.thresholdMinor ?? 0n, rules.singleApproverMaxMinor);

/**
 * One supplier's open bills. A bill being paid with nobody asked is left out:
 * `paidByWeek` already counts it.
 */
export function plansFor(
  supplier: SupplierRecord,
  open: readonly BillRecord[],
  rules: PayingRules,
  today: LocalDay,
): readonly PlannedBill[] {
  return planBills({
    today,
    standing: standingOf(supplier),
    allowanceMinor: supplier.terms?.weeklyAllowanceMinor ?? null,
    askAboveMinor: askAboveOf(rules),
    paidByWeek: rules.paidByWeek.get(supplier.id) ?? new Map(),
    bills: [
      ...rules.approved
        .filter((b) => b.supplierId === supplier.id)
        .map((b) => ({ ...b, mayBeRepeat: false })),
      ...open
        .filter((b) => !(b.payment?.live === true && b.payment.auto))
        .map((b) => ({
          id: b.id,
          amountMinor: b.amountMinor,
          dueOn: b.dueOn,
          mayBeRepeat: b.repeatOf !== null,
        })),
    ],
  });
}
