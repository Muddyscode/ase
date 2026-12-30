/**
 * Suppliers, branches and bills (ADR 0021, rules 5 to 14).
 *
 * The rules here need no database: what a bill may say, when two bills look
 * like the same one, and which bills fit what an owner allows a supplier in a
 * week. Migration 0051 checks the same rules again when a row is written.
 * Nothing here pays: the supplier agent (./agent, unit 65) uses `planBills` to
 * decide whether to pay a bill by itself or ask a person.
 */
import { DomainError } from "../errors";
import { addDays, daysBetween, isLocalDay, type LocalDay } from "../repeating/repeating";

/** The most a bill or a weekly allowance may be, as elsewhere (10^15 kobo). */
export const SUPPLIER_MAX_MINOR = 1_000_000_000_000_000n;
export const BRANCH_NAME_MAX = 60;
export const INVOICE_NUMBER_MAX = 60;
/** A due date may be this far ahead, or this far behind for a late bill. */
export const BILL_DUE_AHEAD_DAYS = 366;
export const BILL_DUE_BEHIND_DAYS = 90;
/**
 * Rule 11: due dates fewer than this many days apart. A weekly bill of the
 * same amount is exactly 7 days apart, so it is not marked.
 */
export const REPEAT_WINDOW_DAYS = 7;

export class InvalidSupplierError extends DomainError {
  readonly code = "invalid_supplier";

  constructor(
    readonly field: string,
    reason: string,
  ) {
    super(`Invalid ${field}: ${reason}`);
  }
}

// --- Suppliers (rules 5, 6 and 9) --------------------------------------------

/**
 * Where a supplier stands with the owner:
 * - `needs_yes`: suggested, and no owner has said yes yet;
 * - `approved`: an owner said yes to the account it has now;
 * - `new_bank_details`: the account changed after the owner's yes;
 * - `payee_removed`: its payee was removed, so there is no account to pay
 *   until the payee is saved again;
 * - `stopped`: an owner stopped it.
 */
export const SUPPLIER_STANDINGS = [
  "needs_yes",
  "approved",
  "new_bank_details",
  "payee_removed",
  "stopped",
] as const;
export type SupplierStanding = (typeof SUPPLIER_STANDINGS)[number];

export function supplierStanding(s: {
  readonly stopped: boolean;
  /** The bank account payee it has now. */
  readonly payeeId: string;
  /** That payee was removed. */
  readonly payeeRemoved: boolean;
  /** The payee the owner's newest yes was for, or null with no yes. */
  readonly approvedPayeeId: string | null;
}): SupplierStanding {
  if (s.stopped) return "stopped";
  if (s.payeeRemoved) return "payee_removed";
  if (s.approvedPayeeId === null) return "needs_yes";
  return s.approvedPayeeId === s.payeeId ? "approved" : "new_bank_details";
}

/** The most to pay a supplier in a week without asking. Zero means "always ask". */
export function weeklyAllowance(minor: bigint): bigint {
  if (minor < 0n || minor > SUPPLIER_MAX_MINOR) {
    throw new InvalidSupplierError("weeklyAllowance", "must be zero or more");
  }
  return minor;
}

export function branchName(name: string): string {
  const trimmed = name.trim();
  if (trimmed.length < 1 || trimmed.length > BRANCH_NAME_MAX) {
    throw new InvalidSupplierError("name", `must be 1 to ${BRANCH_NAME_MAX} characters`);
  }
  return trimmed;
}

// --- Bills (rules 10, 11 and 14) ----------------------------------------------

/** The facts of a bill. They are never edited: a correction is a new bill. */
export interface BillFacts {
  readonly supplierId: string;
  readonly branchId: string | null;
  /** In kobo. */
  readonly amountMinor: bigint;
  readonly dueOn: LocalDay;
  readonly invoiceNumber: string | null;
}

/**
 * How invoice numbers are compared: letters and digits only, in capitals, so
 * "INV-1042" and "inv 1042" are the same invoice. A break between two digits
 * counts, whatever it is written with, so "1/11" and "11/1" are two invoices.
 * Migration 0051 works out `invoice_key` the same way.
 */
export function invoiceKey(invoiceNumber: string): string {
  return invoiceNumber
    .replace(/[^A-Za-z0-9]+/g, " ")
    .replace(/(?<=[0-9]) (?=[0-9])/g, "-")
    .replaceAll(" ", "")
    .toUpperCase();
}

/** Checks a bill a person types on the day `today` (Lagos). */
export function billFacts(input: BillFacts, today: LocalDay): BillFacts {
  if (input.amountMinor <= 0n || input.amountMinor > SUPPLIER_MAX_MINOR) {
    throw new InvalidSupplierError("amount", "must be more than zero");
  }
  if (!isLocalDay(input.dueOn)) throw new InvalidSupplierError("dueOn", "must be a date");
  const ahead = daysBetween(today, input.dueOn);
  if (ahead > BILL_DUE_AHEAD_DAYS) throw new InvalidSupplierError("dueOn", "must be within a year");
  if (ahead < -BILL_DUE_BEHIND_DAYS) {
    throw new InvalidSupplierError(
      "dueOn",
      `can't be more than ${BILL_DUE_BEHIND_DAYS} days in the past`,
    );
  }
  let invoiceNumber: string | null = null;
  if (input.invoiceNumber !== null) {
    invoiceNumber = input.invoiceNumber.trim();
    if (invoiceNumber.length > INVOICE_NUMBER_MAX || invoiceKey(invoiceNumber) === "") {
      throw new InvalidSupplierError(
        "invoiceNumber",
        `must have a letter or digit and at most ${INVOICE_NUMBER_MAX} characters`,
      );
    }
  }
  return Object.freeze({ ...input, invoiceNumber });
}

export function sameFacts(a: BillFacts, b: BillFacts): boolean {
  return (
    a.supplierId === b.supplierId &&
    a.branchId === b.branchId &&
    a.amountMinor === b.amountMinor &&
    a.dueOn === b.dueOn &&
    a.invoiceNumber === b.invoiceNumber
  );
}

/** Rule 11: the same supplier, branch and amount, due close together. */
export function mayBeRepeat(a: BillFacts, b: BillFacts): boolean {
  return (
    a.supplierId === b.supplierId &&
    a.branchId === b.branchId &&
    a.amountMinor === b.amountMinor &&
    Math.abs(daysBetween(a.dueOn, b.dueOn)) < REPEAT_WINDOW_DAYS
  );
}

// --- The week (rules 7 and 8) --------------------------------------------------

/** The Monday of the week `day` is in, the same week the engine's budgets use. */
export function mondayOf(day: LocalDay): LocalDay {
  // 3 January 2000 was a Monday; isLocalDay allows no year before 2000.
  const since = daysBetween("2000-01-03", day) % 7;
  return addDays(day, -(since < 0 ? since + 7 : since));
}

/** Why a bill waits for a person. */
export const ASK_REASONS = [
  "supplier_needs_yes",
  "new_bank_details",
  "payee_removed",
  "supplier_stopped",
  "may_be_repeat",
  "over_week",
  "above_ask_line",
] as const;
export type AskReason = (typeof ASK_REASONS)[number];

export interface OpenBill {
  readonly id: string;
  readonly amountMinor: bigint;
  readonly dueOn: LocalDay;
  readonly mayBeRepeat: boolean;
  /**
   * The day it was paid, for a bill a person approved. It keeps its place by
   * due date, so approving a later bill early never takes an earlier one's.
   */
  readonly paidOn?: LocalDay;
}

export interface PlannedBill {
  readonly id: string;
  /** The day it would be paid: its due date, or today when that has passed. */
  readonly payOn: LocalDay;
  /** Empty: it pays by itself. */
  readonly askBecause: readonly AskReason[];
  /** What the bills ahead of it, and payments already made, leave of the week. */
  readonly leftInWeekMinor: bigint;
}

/**
 * Which of one supplier's open bills pay by themselves. Bills use the weekly
 * allowance in the order they are due, then the order given. Every bill ahead
 * counts, waiting or not, so splitting a big bill into small ones does not
 * get past the allowance, and a later bill never takes an earlier one's place.
 */
export function planBills(input: {
  readonly today: LocalDay;
  readonly standing: SupplierStanding;
  /** The owner's allowance, in kobo; null with no yes. */
  readonly allowanceMinor: bigint | null;
  /** The "ask me above" amount; null when none is set. */
  readonly askAboveMinor: bigint | null;
  /** Paid without a tap so far, by the Monday of the week it was paid. */
  readonly paidByWeek: ReadonlyMap<LocalDay, bigint>;
  /**
   * The open bills, and those a person approved whose week is not over. Not
   * the ones paid without a tap: `paidByWeek` has them. Oldest recorded first.
   */
  readonly bills: readonly OpenBill[];
}): readonly PlannedBill[] {
  const allowance = input.allowanceMinor ?? 0n;
  const used = new Map<LocalDay, bigint>(input.paidByWeek);
  const standing: AskReason | null =
    input.standing === "needs_yes"
      ? "supplier_needs_yes"
      : input.standing === "new_bank_details"
        ? "new_bank_details"
        : input.standing === "payee_removed"
          ? "payee_removed"
          : input.standing === "stopped"
            ? "supplier_stopped"
            : null;
  // Sorting is stable, so bills due the same day keep the order recorded.
  const inOrder = [...input.bills].sort((a, b) =>
    a.dueOn < b.dueOn ? -1 : a.dueOn > b.dueOn ? 1 : 0,
  );
  return inOrder.map((bill) => {
    const day = bill.paidOn ?? input.today;
    const payOn = bill.dueOn < day ? day : bill.dueOn;
    const week = mondayOf(payOn);
    const before = used.get(week) ?? 0n;
    used.set(week, before + bill.amountMinor);
    const left = allowance > before ? allowance - before : 0n;
    const askBecause: AskReason[] = [];
    if (standing !== null) askBecause.push(standing);
    if (bill.mayBeRepeat) askBecause.push("may_be_repeat");
    // With no yes there is no allowance to be over.
    if (standing === null && bill.amountMinor > left) askBecause.push("over_week");
    if (input.askAboveMinor !== null && bill.amountMinor > input.askAboveMinor) {
      askBecause.push("above_ask_line");
    }
    return { id: bill.id, payOn, askBecause, leftInWeekMinor: left };
  });
}
