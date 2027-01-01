/**
 * What the supplier agent says about a bill (ADR 0021, rules 17 and 19).
 * Built from what was recorded, never written by Claude.
 */
import type { BillWait, LocalDay } from "@ase/domain";
import { dayWords, limitWords, nairaWords } from "../repeating/runner";
import type { BillRecord } from "./ports";

/** "₦85,000", or "₦85,000.50" when there are kobo. */
export const amountWords = (minor: bigint): string => nairaWords(minor).replace(/\.00$/, "");

type Named = Pick<
  BillRecord,
  "supplierName" | "branchName" | "invoiceNumber" | "dueOn" | "amountMinor"
>;

/** "invoice 1042, Yaba branch, due 8 January 2027". */
export function billWords(bill: Pick<Named, "invoiceNumber" | "branchName" | "dueOn">): string {
  return [
    bill.invoiceNumber === null ? "a bill with no invoice number" : `invoice ${bill.invoiceNumber}`,
    ...(bill.branchName === null ? [] : [`${bill.branchName} branch`]),
    `due ${dayWords(bill.dueOn)}`,
  ].join(", ");
}

/** What the engine, Claude's check and the receipt read as the payment's task. */
export const taskWords = (bill: Named): string =>
  `Pay ${bill.supplierName} for ${billWords(bill)}.`;

export const REASON_WORDS =
  "A person in this business recorded this bill, and an owner said yes to this supplier and its account.";

/**
 * Rule 19, once a bill is paid: "Paid Mama Nkechi Foods ₦85,000 for invoice
 * 1042, Yaba branch, due 8 January 2027. ₦85,000 of the ₦150,000 you allow
 * them each week. Recorded by Tunde."
 */
export function whyPaid(bill: BillRecord, people: ReadonlyMap<string, string>): string | null {
  const p = bill.payment;
  if (bill.status !== "paid" || p === null) return null;
  const name = (id: string) => people.get(id) ?? "someone no longer here";
  const because = p.auto
    ? `${amountWords(p.weekUsedMinor)} of the ${amountWords(p.weeklyAllowanceMinor)} you allow them each week.`
    : `Approved by ${p.approvedBy.length === 0 ? "a person" : p.approvedBy.map(name).join(" and ")}.`;
  return `Paid ${bill.supplierName} ${amountWords(bill.amountMinor)} for ${billWords(bill)}. ${because} Recorded by ${name(bill.recordedBy)}.`;
}

export interface Notice {
  readonly title: string;
  readonly body: string;
}

/** Why an open bill isn't paid, and what to do about it. */
export function waitNotice(bill: BillRecord, code: BillWait, rule: string | null): Notice {
  const what = `${amountWords(bill.amountMinor)} to ${bill.supplierName} for ${billWords(bill)}`;
  const notice = (title: string, rest: string): Notice => ({ title, body: `${what}. ${rest}` });
  switch (code) {
    case "supplier_needs_yes":
      return notice(
        `${bill.supplierName} needs your yes`,
        "No owner has said yes to paying this supplier. Say yes on the suppliers page and the bill is paid.",
      );
    case "new_bank_details":
      return notice(
        `Check ${bill.supplierName}'s new bank details`,
        "Its account changed after an owner's yes, so nothing is paid. Look at the new account and say yes again.",
      );
    case "payee_removed":
      return notice(
        `${bill.supplierName} has no account to pay`,
        "Its payee was removed. Save the account again, then say yes to the supplier.",
      );
    case "supplier_stopped":
      return notice(
        `A bill for ${bill.supplierName} is not being paid`,
        "An owner stopped this supplier. Cancel the bill, or say yes to the supplier again.",
      );
    case "limit": {
      const which = limitWords(bill.limitsStopping);
      return notice(
        "A limit stops a supplier's bill",
        `${which.charAt(0).toUpperCase()}${which.slice(1)} on the supplier agent's rules stops it, so it is not paid. Raise it on the rules page and the bill is paid.`,
      );
    }
    case "rules":
      return notice(
        "Your rules stop a supplier's bill",
        `It is not paid because ${ruleWords(rule)}.`,
      );
    case "blocked":
      return notice(
        `A payment to ${bill.supplierName} was blocked`,
        "The check before each payment blocked it three times, so it is not tried again. Open the bill to see why, then try again or cancel it.",
      );
    case "daily_limit":
      return notice(
        "The sandbox made all its payments for today",
        "The bill is tried again as soon as the sandbox may make payments again.",
      );
    case "no_answer":
      return notice(
        `A bill for ${bill.supplierName} is still waiting`,
        "It was sent for approval three times and nobody answered, so it is not sent again. Open the bill to try again, or cancel it.",
      );
    case "bank_error":
      return notice(
        `A bill for ${bill.supplierName} did not go through`,
        "There was a bank or network error three times. No money left. Open the bill to try again.",
      );
    case "bank_refused":
      return notice(
        `The bank refused a payment to ${bill.supplierName}`,
        "No money left. Check the account with the supplier, then open the bill to try again.",
      );
    case "returned":
      return notice(
        `The bank returned a payment to ${bill.supplierName}`,
        "The money is back in the wallet. Check the account with the supplier, then open the bill to try again.",
      );
  }
}

const RULE_WORDS: Readonly<Record<string, string>> = {
  payee_not_allowed: "its rules don't allow this payee",
  rail_not_in_mandate: "its rules don't allow bank transfers",
  payee_cooling_off:
    "the supplier's account is still in its waiting period. It is looked at again every few hours",
  agent_paused: "the supplier agent is paused",
  mandate_inactive: "the supplier agent has no rules in force",
};
const ruleWords = (code: string | null): string =>
  (code === null ? undefined : RULE_WORDS[code]) ?? "one of the supplier agent's rules blocks it";

const whose = (supplier: string, branch: string | null) =>
  branch === null ? supplier : `${supplier}, ${branch} branch`;

export const figureNotice = (supplier: string, branch: string | null, due: LocalDay): Notice => ({
  title: `How much is ${supplier}'s bill?`,
  body: `${whose(supplier, branch)}: the regular bill due ${dayWords(due)} needs its amount. Give it and it is paid on time.`,
});

/** Dates that passed with no bill: no amount came, or the agent was paused. */
export function missedNotice(
  regular: { supplierName: string; branchName: string | null; amountMinor: bigint | null },
  due: LocalDay,
  many: boolean,
): Notice {
  const { supplierName: supplier, branchName, amountMinor } = regular;
  const which = many ? `the bills due since ${dayWords(due)}` : `the bill due ${dayWords(due)}`;
  const title =
    amountMinor === null
      ? `No amount was given for ${supplier}`
      : `${supplier}'s regular ${many ? "bills were" : "bill was"} missed`;
  const why =
    amountMinor === null
      ? "had no amount"
      : `${many ? "were" : "was"} not made in time, such as when the supplier agent is paused`;
  return {
    title,
    body: `${whose(supplier, branchName)}: ${which} ${why}, so nothing was paid. Record ${many ? "each one" : "it"} as a bill if it is still owed.`,
  };
}
