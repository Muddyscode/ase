/**
 * Branches, suppliers and bills, for people (ADR 0021, rules 5 to 14).
 *
 * An owner says yes to a supplier once, up to an amount a week. Owners and
 * payers record what is owed. Each open bill says whether it would pay by
 * itself, or why it will ask. Nothing here moves money: ./runner does, through
 * the engine every payment goes through.
 */
import {
  FRESH_SIGN_IN_ABOVE_MINOR,
  FRESH_SIGN_IN_WINDOW_MS,
  billFacts,
  branchName,
  lagosDay,
  regularNext,
  regularStart,
  sameFacts,
  weeklyAllowance,
  type BillFacts,
  type LocalDay,
  type PlannedBill,
  type SupplierStanding,
} from "@ase/domain";
import type { SessionTimes } from "../approvals/approvals";
import type { Member } from "../member/ports";
import type { Clock } from "../ports";
import type {
  BillRecord,
  BillStatus,
  BranchRecord,
  NewRegular,
  PayeeNameConfirmed,
  RegularRecord,
  SupplierRecord,
  SuppliersStore,
  SuppliersTransaction,
} from "./ports";
import { plansFor, standingOf } from "./plan";
import { whyPaid } from "./words";

export interface SuppliersDeps {
  readonly store: SuppliersStore;
  readonly clock: Clock;
}

const forbidden = { kind: "forbidden" } as const;
type Forbidden = typeof forbidden;
const notFound = { kind: "not_found" } as const;
type NotFound = typeof notFound;

/** Everyone who sees the money: not developers. */
const sees = (m: Member) => m.role !== "developer";
/** Rule 6: only an owner decides whom the agent may pay, and how much. */
const isOwner = (m: Member) => m.role === "owner";
/** Rule 10. */
const records = (m: Member) => m.role === "owner" || m.role === "payer";

/** How many paid, declined or cancelled bills a list shows. */
export const CLOSED_BILLS_SHOWN = 100;

// --- Branches (rule 21) --------------------------------------------------------

export type ListBranchesOutcome =
  { readonly kind: "ok"; readonly branches: readonly BranchRecord[] } | Forbidden;

export function listBranches(deps: SuppliersDeps) {
  return async (member: Member): Promise<ListBranchesOutcome> => {
    if (!sees(member)) return forbidden;
    return deps.store.inWorkspace(member.workspaceId, async (tx) => ({
      kind: "ok",
      branches: await tx.branches(),
    }));
  };
}

export type AddBranchOutcome =
  | { readonly kind: "added"; readonly branch: BranchRecord }
  | { readonly kind: "name_taken" }
  | Forbidden;

export function addBranch(deps: SuppliersDeps) {
  return async (member: Member, name: string): Promise<AddBranchOutcome> => {
    if (!isOwner(member)) return forbidden;
    const checked = branchName(name);
    return deps.store.inWorkspace(member.workspaceId, async (tx) => {
      const branch = await tx.addBranch(checked, member.userId);
      return branch === null ? { kind: "name_taken" } : { kind: "added", branch };
    });
  };
}

export type CloseBranchOutcome =
  { readonly kind: "closed"; readonly branch: BranchRecord } | NotFound | Forbidden;

/** Closing twice answers the same. Its bills and receipts keep its name. */
export function closeBranch(deps: SuppliersDeps) {
  return async (member: Member, id: string): Promise<CloseBranchOutcome> => {
    if (!isOwner(member)) return forbidden;
    return deps.store.inWorkspace(member.workspaceId, async (tx) => {
      const branch = await tx.branch(id);
      if (branch === null) return notFound;
      if (branch.closedAt === null) await tx.closeBranch(id);
      return { kind: "closed", branch: (await tx.branch(id)) ?? branch };
    });
  };
}

// --- Suppliers (rules 5, 6 and 9) -------------------------------------------------

export interface SupplierView {
  readonly supplier: SupplierRecord;
  readonly standing: SupplierStanding;
}

const view = (supplier: SupplierRecord): SupplierView => ({
  supplier,
  standing: standingOf(supplier),
});

async function reread(tx: SuppliersTransaction, id: string): Promise<SupplierView> {
  const s = await tx.supplier(id);
  if (s === null) throw new Error("supplier vanished after a write");
  return view(s);
}

export type ListSuppliersOutcome =
  { readonly kind: "ok"; readonly suppliers: readonly SupplierView[] } | Forbidden;

export function listSuppliers(deps: SuppliersDeps) {
  return async (member: Member): Promise<ListSuppliersOutcome> => {
    if (!sees(member)) return forbidden;
    return deps.store.inWorkspace(member.workspaceId, async (tx) => ({
      kind: "ok",
      suppliers: (await tx.suppliers()).map(view),
    }));
  };
}

/**
 * An allowance is a standing yes to money leaving, so above ₦5,000,000 it
 * needs a recent sign-in, as approving one payment of that size does.
 */
function needsFreshSignIn(allowance: bigint, session: SessionTimes, now: number): boolean {
  if (allowance <= FRESH_SIGN_IN_ABOVE_MINOR) return false;
  const at = session.signedInAt;
  return at === null || at > now || now - at > FRESH_SIGN_IN_WINDOW_MS;
}

const freshSignIn = { kind: "fresh_sign_in" } as const;
type FreshSignIn = typeof freshSignIn;

/** Why the owner's yes to the bank's name was not taken (rule 9). */
export type ConfirmNameProblem = {
  readonly kind:
    | "payee_name_differs"
    /** Changed bank details always wait. */
    | "payee_must_wait"
    | "confirm_fresh_sign_in";
};

/**
 * A new supplier skips the 24-hour wait once an owner says the bank's own
 * name is who they mean to pay, having signed in within 15 minutes.
 */
function confirmName(
  s: SupplierRecord,
  name: string | null,
  session: SessionTimes,
  now: number,
): PayeeNameConfirmed | ConfirmNameProblem | null {
  if (name === null) return null;
  if (s.payeeReplacesAnother) return { kind: "payee_must_wait" };
  if (name !== s.verifiedName) return { kind: "payee_name_differs" };
  const at = session.signedInAt;
  if (at === null || at > now || now - at > FRESH_SIGN_IN_WINDOW_MS) {
    return { kind: "confirm_fresh_sign_in" };
  }
  return { name, signedInAt: at };
}

/** Thrown inside a transaction so what it wrote is undone with it. */
class Undo extends Error {
  constructor(readonly problem: ConfirmNameProblem) {
    super("undo");
  }
}

export type AddSupplierOutcome =
  | { readonly kind: "saved"; readonly supplier: SupplierView }
  | { readonly kind: "payee_not_found" }
  | { readonly kind: "already_supplier" }
  /** A payer may suggest a supplier, but not set what it is allowed. */
  | { readonly kind: "owner_sets_allowance" }
  | ConfirmNameProblem
  | FreshSignIn
  | Forbidden;

/**
 * With an allowance, from an owner, it is approved at once. Without one it
 * is a suggestion that waits for an owner's yes.
 */
export function addSupplier(deps: SuppliersDeps) {
  return async (
    member: Member,
    body: {
      readonly payeeId: string;
      readonly weeklyAllowanceMinor: bigint | null;
      /** The bank's name, as the owner read it and said yes to. */
      readonly confirmPayeeName?: string | null;
    },
    session: SessionTimes,
  ): Promise<AddSupplierOutcome> => {
    if (!records(member)) return forbidden;
    if (body.weeklyAllowanceMinor !== null && !isOwner(member)) {
      return { kind: "owner_sets_allowance" };
    }
    const allowance =
      body.weeklyAllowanceMinor === null ? null : weeklyAllowance(body.weeklyAllowanceMinor);
    if (allowance !== null && needsFreshSignIn(allowance, session, deps.clock.now())) {
      return freshSignIn;
    }
    const add = async (tx: SuppliersTransaction): Promise<AddSupplierOutcome> => {
      if (!(await tx.livePayee(body.payeeId))) return { kind: "payee_not_found" };
      const id = await tx.addSupplier(body.payeeId, member.userId);
      if (id === null) return { kind: "already_supplier" };
      if (allowance !== null) {
        const { supplier } = await reread(tx, id);
        const confirmed = confirmName(
          supplier,
          body.confirmPayeeName ?? null,
          session,
          deps.clock.now(),
        );
        if (confirmed !== null && "kind" in confirmed) throw new Undo(confirmed);
        await tx.addTerms({
          supplierId: id,
          version: 1,
          payeeId: body.payeeId,
          weeklyAllowanceMinor: allowance,
          setBy: member.userId,
          confirmed,
        });
      }
      return { kind: "saved", supplier: await reread(tx, id) };
    };
    try {
      return await deps.store.inWorkspace(member.workspaceId, add);
    } catch (error) {
      if (error instanceof Undo) return error.problem;
      throw error;
    }
  };
}

export type ApproveSupplierOutcome =
  | { readonly kind: "saved"; readonly supplier: SupplierView }
  /** Its bank details changed since the owner looked. */
  | { readonly kind: "account_changed" }
  /** There is no account to say yes to. */
  | { readonly kind: "payee_removed" }
  | ConfirmNameProblem
  | FreshSignIn
  | NotFound
  | Forbidden;

/**
 * An owner's yes, for the account they were shown (`payeeId`), up to an
 * amount a week. A new yes replaces the last one, confirms new bank details
 * and starts a stopped supplier again.
 */
export function approveSupplier(deps: SuppliersDeps) {
  return async (
    member: Member,
    id: string,
    body: {
      readonly payeeId: string;
      readonly weeklyAllowanceMinor: bigint;
      readonly confirmPayeeName?: string | null;
    },
    session: SessionTimes,
  ): Promise<ApproveSupplierOutcome> => {
    if (!isOwner(member)) return forbidden;
    const allowance = weeklyAllowance(body.weeklyAllowanceMinor);
    if (needsFreshSignIn(allowance, session, deps.clock.now())) return freshSignIn;
    return deps.store.inWorkspace(member.workspaceId, async (tx) => {
      const s = await tx.supplier(id, true);
      if (s === null) return notFound;
      if (s.payeeId !== body.payeeId) return { kind: "account_changed" };
      if (s.payeeRemoved) return { kind: "payee_removed" };
      const confirmed = confirmName(s, body.confirmPayeeName ?? null, session, deps.clock.now());
      if (confirmed !== null && "kind" in confirmed) return confirmed;
      // The same yes again (a double tap) changes nothing.
      const same =
        standingOf(s) === "approved" &&
        s.terms?.weeklyAllowanceMinor === allowance &&
        (confirmed === null || s.terms.payeeConfirmedBy !== null);
      if (!same) {
        await tx.addTerms({
          supplierId: id,
          version: (s.terms?.version ?? 0) + 1,
          payeeId: s.payeeId,
          weeklyAllowanceMinor: allowance,
          setBy: member.userId,
          confirmed,
        });
      }
      return { kind: "saved", supplier: await reread(tx, id) };
    });
  };
}

export type StopSupplierOutcome =
  { readonly kind: "saved"; readonly supplier: SupplierView } | NotFound | Forbidden;

/** Its open bills stay, and none of them pays by itself. */
export function stopSupplier(deps: SuppliersDeps) {
  return async (member: Member, id: string): Promise<StopSupplierOutcome> => {
    if (!isOwner(member)) return forbidden;
    return deps.store.inWorkspace(member.workspaceId, async (tx) => {
      const s = await tx.supplier(id, true);
      if (s === null) return notFound;
      if (s.stoppedAt === null) await tx.stopSupplier(id, member.userId);
      return { kind: "saved", supplier: await reread(tx, id) };
    });
  };
}

// --- Bills (rules 7, 10, 11 and 14) -------------------------------------------------

export interface BillView {
  readonly bill: BillRecord;
  /** Whether it would pay by itself, and when. Null once it is closed. */
  readonly plan: PlannedBill | null;
  /** Rule 19: why it was paid, in one sentence. Null until it is. */
  readonly why: string | null;
}

const closedView = (bill: BillRecord, people: ReadonlyMap<string, string>): BillView => ({
  bill,
  plan: null,
  why: whyPaid(bill, people),
});

async function viewBill(
  tx: SuppliersTransaction,
  bill: BillRecord,
  today: LocalDay,
): Promise<BillView> {
  if (bill.status !== "open") return closedView(bill, await tx.people());
  const supplier = await tx.supplier(bill.supplierId);
  if (supplier === null) throw new Error("a bill's supplier is missing");
  const rules = await tx.payingRules(today);
  const plans = plansFor(supplier, await tx.openBills(bill.supplierId), rules, today);
  return { bill, plan: plans.find((p) => p.id === bill.id) ?? null, why: null };
}

async function mustView(tx: SuppliersTransaction, id: string, today: LocalDay): Promise<BillView> {
  const bill = await tx.bill(id);
  if (bill === null) throw new Error("bill vanished after a write");
  return viewBill(tx, bill, today);
}

export type ListBillsOutcome =
  { readonly kind: "ok"; readonly bills: readonly BillView[] } | Forbidden;

/** Every open bill, soonest due first; or the latest that were paid, declined or cancelled. */
export function listBills(deps: SuppliersDeps) {
  return async (member: Member, status: BillStatus): Promise<ListBillsOutcome> => {
    if (!sees(member)) return forbidden;
    const today = lagosDay(deps.clock.now());
    return deps.store.inWorkspace(member.workspaceId, async (tx) => {
      if (status !== "open") {
        const people = await tx.people();
        const bills = await tx.closedBills(status, CLOSED_BILLS_SHOWN);
        return { kind: "ok", bills: bills.map((bill) => closedView(bill, people)) };
      }
      const open = await tx.openBills();
      const rules = await tx.payingRules(today);
      const plans = new Map<string, PlannedBill>();
      for (const s of await tx.suppliers()) {
        const own = open.filter((b) => b.supplierId === s.id);
        for (const p of plansFor(s, own, rules, today)) plans.set(p.id, p);
      }
      return {
        kind: "ok",
        bills: open.map((bill) => ({ bill, plan: plans.get(bill.id) ?? null, why: null })),
      };
    });
  };
}

/** Its payment is out or waiting for a person, so the bill stays until that ends. */
const paymentOut = { kind: "payment_out" } as const;
type PaymentOut = typeof paymentOut;

export type RecordBillOutcome =
  | { readonly kind: "recorded"; readonly bill: BillView }
  /** The same request again: this is the bill it made the first time. */
  | { readonly kind: "replayed"; readonly bill: BillView }
  | { readonly kind: "key_reused" }
  | { readonly kind: "supplier_not_found" }
  | { readonly kind: "supplier_stopped" }
  | { readonly kind: "branch_not_found" }
  /** Rule 11. */
  | { readonly kind: "invoice_already_recorded"; readonly billId: string }
  /** Rule 14: the bill to correct isn't open here. */
  | { readonly kind: "nothing_to_correct" }
  | PaymentOut
  | Forbidden;

export function recordBill(deps: SuppliersDeps) {
  return async (
    member: Member,
    /** From the Idempotency-Key header. */
    key: string,
    input: BillFacts,
    /** The open bill this one corrects: it is cancelled in the same step. */
    replacesBillId: string | null,
  ): Promise<RecordBillOutcome> => {
    if (!records(member)) return forbidden;
    const today = lagosDay(deps.clock.now());
    const asked: BillFacts = { ...input, invoiceNumber: input.invoiceNumber?.trim() ?? null };
    return deps.store.inWorkspace(member.workspaceId, async (tx): Promise<RecordBillOutcome> => {
      await tx.lockKey(member.userId, key);
      const before = await tx.billByKey(member.userId, key);
      if (before !== null) {
        return sameFacts(before, asked) && before.replacesBillId === replacesBillId
          ? { kind: "replayed", bill: await viewBill(tx, before, today) }
          : { kind: "key_reused" };
      }
      const facts = billFacts(asked, today);

      // Every check comes before the first write, so a refused correction
      // leaves the old bill as it was.
      const supplier = await tx.supplier(facts.supplierId, true);
      if (supplier === null) return { kind: "supplier_not_found" };
      if (supplier.stoppedAt !== null) return { kind: "supplier_stopped" };
      if (facts.branchId !== null) {
        const branch = await tx.branch(facts.branchId);
        if (branch === null || branch.closedAt !== null) return { kind: "branch_not_found" };
      }
      if (replacesBillId !== null) {
        const old = await tx.bill(replacesBillId, true);
        if (old === null || old.status !== "open") return { kind: "nothing_to_correct" };
        if (old.payment?.live === true) return paymentOut;
      }
      if (facts.invoiceNumber !== null) {
        const same = await tx.billByInvoice(facts.supplierId, facts.invoiceNumber);
        if (same !== null && same !== replacesBillId) {
          return { kind: "invoice_already_recorded", billId: same };
        }
      }

      if (replacesBillId !== null) await tx.cancelBill(replacesBillId, member.userId);
      const id = await tx.addBill({
        facts,
        replacesBillId,
        recordedBy: member.userId,
        key,
        regularId: null,
      });
      return { kind: "recorded", bill: await mustView(tx, id, today) };
    });
  };
}

export type CancelBillOutcome =
  | { readonly kind: "cancelled"; readonly bill: BillView }
  /** It was paid or declined. */
  | { readonly kind: "closed"; readonly status: "paid" | "declined" }
  | PaymentOut
  | NotFound
  | Forbidden;

/** Cancelling twice answers the same. */
export function cancelBill(deps: SuppliersDeps) {
  return async (member: Member, id: string): Promise<CancelBillOutcome> => {
    if (!records(member)) return forbidden;
    const today = lagosDay(deps.clock.now());
    return deps.store.inWorkspace(member.workspaceId, async (tx) => {
      const bill = await tx.bill(id, true);
      if (bill === null) return notFound;
      if (bill.status === "paid" || bill.status === "declined") {
        return { kind: "closed", status: bill.status };
      }
      if (bill.payment?.live === true) return paymentOut;
      if (bill.status === "open") await tx.cancelBill(id, member.userId);
      return { kind: "cancelled", bill: await mustView(tx, id, today) };
    });
  };
}

export type PayAgainOutcome =
  | { readonly kind: "asked"; readonly bill: BillView }
  | { readonly kind: "closed"; readonly status: "paid" | "declined" | "cancelled" }
  | PaymentOut
  | NotFound
  | Forbidden;

/**
 * "Try again", for a bill the agent stopped trying: the bank refused it, or
 * nobody answered. It skips no rule: the agent looks at the bill afresh.
 */
export function payBillAgain(deps: SuppliersDeps) {
  return async (member: Member, id: string): Promise<PayAgainOutcome> => {
    if (!records(member)) return forbidden;
    const today = lagosDay(deps.clock.now());
    return deps.store.inWorkspace(member.workspaceId, async (tx) => {
      const bill = await tx.bill(id, true);
      if (bill === null) return notFound;
      if (bill.status !== "open") return { kind: "closed", status: bill.status };
      if (bill.payment?.live === true) return paymentOut;
      await tx.tryAgain(id);
      return { kind: "asked", bill: await mustView(tx, id, today) };
    });
  };
}

// --- Regular bills (rule 13) ----------------------------------------------------------

export interface RegularView {
  readonly regular: RegularRecord;
  /** The next date it makes a bill for; null once stopped. */
  readonly nextDue: LocalDay | null;
}

const regularView = (regular: RegularRecord): RegularView => ({
  regular,
  nextDue: regular.stoppedAt === null ? regularNext(regular) : null,
});

export type ListRegularsOutcome =
  { readonly kind: "ok"; readonly regulars: readonly RegularView[] } | Forbidden;

export function listRegulars(deps: SuppliersDeps) {
  return async (member: Member): Promise<ListRegularsOutcome> => {
    if (!sees(member)) return forbidden;
    return deps.store.inWorkspace(member.workspaceId, async (tx) => ({
      kind: "ok",
      regulars: (await tx.regulars()).map(regularView),
    }));
  };
}

export type SetUpRegularOutcome =
  | { readonly kind: "set_up" | "replayed"; readonly regular: RegularView }
  | { readonly kind: "key_reused" }
  | { readonly kind: "supplier_not_found" }
  | { readonly kind: "supplier_stopped" }
  | { readonly kind: "branch_not_found" }
  | Forbidden;

export function setUpRegular(deps: SuppliersDeps) {
  return async (member: Member, key: string, input: NewRegular): Promise<SetUpRegularOutcome> => {
    if (!records(member)) return forbidden;
    const today = lagosDay(deps.clock.now());
    return deps.store.inWorkspace(member.workspaceId, async (tx): Promise<SetUpRegularOutcome> => {
      await tx.lockKey(member.userId, key);
      const before = await tx.regularByKey(member.userId, key);
      if (before !== null) {
        const same =
          before.supplierId === input.supplierId &&
          before.branchId === input.branchId &&
          before.amountMinor === input.amountMinor &&
          before.every === input.every &&
          before.firstDue === input.firstDue;
        return same ? { kind: "replayed", regular: regularView(before) } : { kind: "key_reused" };
      }
      regularStart(input.firstDue, today);
      // Its first bill has to be one a person could record.
      billFacts(
        {
          supplierId: input.supplierId,
          branchId: input.branchId,
          amountMinor: input.amountMinor ?? 1n,
          dueOn: input.firstDue,
          invoiceNumber: null,
        },
        today,
      );
      const supplier = await tx.supplier(input.supplierId);
      if (supplier === null) return { kind: "supplier_not_found" };
      if (supplier.stoppedAt !== null) return { kind: "supplier_stopped" };
      if (input.branchId !== null) {
        const branch = await tx.branch(input.branchId);
        if (branch === null || branch.closedAt !== null) return { kind: "branch_not_found" };
      }
      const id = await tx.addRegular({ ...input, setBy: member.userId, key });
      const made = await tx.regular(id);
      if (made === null) throw new Error("regular bill vanished after a write");
      return { kind: "set_up", regular: regularView(made) };
    });
  };
}

export type StopRegularOutcome =
  { readonly kind: "stopped"; readonly regular: RegularView } | NotFound | Forbidden;

/** Bills it already made stay. Stopping twice answers the same. */
export function stopRegular(deps: SuppliersDeps) {
  return async (member: Member, id: string): Promise<StopRegularOutcome> => {
    if (!records(member)) return forbidden;
    return deps.store.inWorkspace(member.workspaceId, async (tx) => {
      const r = await tx.regular(id, true);
      if (r === null) return notFound;
      if (r.stoppedAt === null) await tx.stopRegular(id, member.userId);
      return { kind: "stopped", regular: regularView((await tx.regular(id)) ?? r) };
    });
  };
}

export type RegularFigureOutcome =
  | { readonly kind: "recorded" | "replayed"; readonly bill: BillView }
  | { readonly kind: "key_reused" }
  /** Its amount is fixed, so it needs no figure. */
  | { readonly kind: "fixed_amount" }
  /** The figure was for a date already dealt with. */
  | { readonly kind: "other_date"; readonly nextDue: LocalDay }
  | { readonly kind: "stopped" }
  | { readonly kind: "branch_not_found" }
  | { readonly kind: "invoice_already_recorded"; readonly billId: string }
  | NotFound
  | Forbidden;

/** This date's figure for a regular whose amount changes: it becomes the bill. */
export function recordRegularFigure(deps: SuppliersDeps) {
  return async (
    member: Member,
    id: string,
    key: string,
    input: {
      readonly dueOn: LocalDay;
      readonly amountMinor: bigint;
      readonly invoiceNumber: string | null;
    },
  ): Promise<RegularFigureOutcome> => {
    if (!records(member)) return forbidden;
    const today = lagosDay(deps.clock.now());
    return deps.store.inWorkspace(member.workspaceId, async (tx): Promise<RegularFigureOutcome> => {
      await tx.lockKey(member.userId, key);
      const r = await tx.regular(id, true);
      if (r === null) return notFound;
      const asked: BillFacts = {
        supplierId: r.supplierId,
        branchId: r.branchId,
        amountMinor: input.amountMinor,
        dueOn: input.dueOn,
        invoiceNumber: input.invoiceNumber?.trim() ?? null,
      };
      const before = await tx.billByKey(member.userId, key);
      if (before !== null) {
        return sameFacts(before, asked) && before.regularId === id
          ? { kind: "replayed", bill: await viewBill(tx, before, today) }
          : { kind: "key_reused" };
      }
      if (r.amountMinor !== null) return { kind: "fixed_amount" };
      if (r.stoppedAt !== null) return { kind: "stopped" };
      const due = regularNext(r);
      if (input.dueOn !== due) return { kind: "other_date", nextDue: due };
      const facts = billFacts(asked, today);
      const supplier = await tx.supplier(r.supplierId, true);
      if (supplier === null || supplier.stoppedAt !== null) return { kind: "stopped" };
      if (r.branchId !== null && (await tx.branch(r.branchId))?.closedAt !== null) {
        return { kind: "branch_not_found" };
      }
      if (facts.invoiceNumber !== null) {
        const same = await tx.billByInvoice(r.supplierId, facts.invoiceNumber);
        if (same !== null) return { kind: "invoice_already_recorded", billId: same };
      }
      const bill = await tx.addBill({
        facts,
        replacesBillId: null,
        recordedBy: member.userId,
        key,
        regularId: id,
      });
      await tx.noteRegular(id, { doneThrough: due });
      return { kind: "recorded", bill: await mustView(tx, bill, today) };
    });
  };
}
