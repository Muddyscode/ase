/**
 * Payees, for people (ADR 0018, 4.5). Owners and payers list them, add them
 * and change their bank details. Every new account runs the bank's name
 * check and the cooling-off period. New details for an existing payee start
 * the ladder's hold: for that long a person approves every payment to it
 * (ADR 0016 rule 13).
 */
import {
  InvalidPayeeError,
  bankChangeHoldEnds,
  bankDetails,
  payeeLabel,
  type Instant,
  type PayeeId,
} from "@ase/domain";
import type { Member } from "../member/ports";
import type { Clock } from "../ports";
import type { AccountNameCheck, PayeeRecord, PayeesStore, PayeesTransaction } from "./ports";

const forbidden = { kind: "forbidden" } as const;
type Forbidden = typeof forbidden;

/** Owners and payers manage payees. Approvers see a payee inside a payment. */
const managesPayees = (m: Member) => m.role === "owner" || m.role === "payer";

export interface PayeeView {
  readonly payee: PayeeRecord;
  /** Set while new bank details are on hold (rule 13). */
  readonly holdUntil: Instant | null;
}

async function view(tx: PayeesTransaction, payee: PayeeRecord, now: Instant): Promise<PayeeView> {
  if (payee.replacesPayeeId === null) return { payee, holdUntil: null };
  const ends = bankChangeHoldEnds(payee.createdAt, await tx.bankChangeHoldHours());
  return { payee, holdUntil: ends > now ? ends : null };
}

export interface PayeesDeps {
  readonly store: PayeesStore;
  readonly clock: Clock;
}

export type ListWorkspacePayeesOutcome =
  { readonly kind: "ok"; readonly payees: readonly PayeeView[] } | Forbidden;

export function listWorkspacePayees(deps: PayeesDeps) {
  return async (member: Member): Promise<ListWorkspacePayeesOutcome> => {
    if (!managesPayees(member)) return forbidden;
    const now = deps.clock.now();
    return deps.store.inWorkspace(member.workspaceId, async (tx) => {
      const live = await tx.live();
      const payees: PayeeView[] = [];
      for (const p of live) payees.push(await view(tx, p, now));
      return { kind: "ok", payees };
    });
  };
}

export type SavePayeeOutcome =
  | { readonly kind: "saved"; readonly payee: PayeeView }
  | Forbidden
  | { readonly kind: "invalid"; readonly field: string; readonly reason: string }
  /** The bank's name check found no such account. */
  | { readonly kind: "no_such_account" }
  /** The bank's name check could not be made. Nothing was saved. */
  | { readonly kind: "name_check_unavailable" }
  /** A live payee already has these details. */
  | { readonly kind: "duplicate" };

export interface ManagePayeesDeps extends PayeesDeps {
  readonly nameCheck: AccountNameCheck;
}

type Checked =
  | { readonly kind: "found"; readonly name: string }
  | { readonly kind: "no_such_account" }
  | { readonly kind: "name_check_unavailable" };

/** The name check is a call to a bank, so it runs outside any transaction. */
async function checkName(
  nameCheck: AccountNameCheck,
  bankCode: string,
  accountNumber: string,
): Promise<Checked> {
  try {
    const found = await nameCheck.resolve(bankCode, accountNumber);
    const name = found?.accountName.trim() ?? "";
    if (name === "") return { kind: "no_such_account" };
    // The database keeps at most 100 characters of it.
    return { kind: "found", name: name.slice(0, 100) };
  } catch {
    return { kind: "name_check_unavailable" };
  }
}

function invalid(error: unknown) {
  if (error instanceof InvalidPayeeError) {
    return { kind: "invalid", field: error.field, reason: error.message } as const;
  }
  throw error;
}

export function addWorkspacePayee(deps: ManagePayeesDeps) {
  return async (
    member: Member,
    body: { readonly name: string; readonly bankCode: string; readonly accountNumber: string },
  ): Promise<SavePayeeOutcome> => {
    if (!managesPayees(member)) return forbidden;
    let label: string;
    let details: ReturnType<typeof bankDetails>;
    try {
      label = payeeLabel(body.name);
      details = bankDetails(body.bankCode, body.accountNumber);
    } catch (error) {
      return invalid(error);
    }
    const checked = await checkName(deps.nameCheck, details.bankCode, details.accountNumber);
    if (checked.kind !== "found") return checked;
    const now = deps.clock.now();
    return deps.store.inWorkspace(member.workspaceId, async (tx) => {
      const added = await tx.add({
        label,
        ...details,
        verifiedName: checked.name,
        addedBy: member.userId,
        replaces: null,
      });
      if (added.kind === "duplicate") return added;
      return { kind: "saved", payee: await view(tx, added.payee, now) };
    });
  };
}

export type ChangePayeeOutcome =
  | SavePayeeOutcome
  | { readonly kind: "not_found" }
  /** These details were already replaced by newer ones. */
  | { readonly kind: "replaced" }
  /** A payee's name is part of what was checked, so it changes only with new details. */
  | { readonly kind: "name_only" }
  | { readonly kind: "same_details" };

/**
 * New bank details for a payee. The old payee is disabled and the new one
 * names it, so its history stays readable; the hold starts now (rule 13).
 * A new name on its own is refused: payees are never edited (ADR 0004).
 */
export function changeWorkspacePayee(deps: ManagePayeesDeps) {
  return async (
    member: Member,
    id: PayeeId,
    body: {
      readonly name?: string | undefined;
      readonly bankCode?: string | undefined;
      readonly accountNumber?: string | undefined;
    },
  ): Promise<ChangePayeeOutcome> => {
    if (!managesPayees(member)) return forbidden;
    if (body.bankCode === undefined || body.accountNumber === undefined) {
      return { kind: "name_only" };
    }
    let label: string | null = null;
    let details: ReturnType<typeof bankDetails>;
    try {
      if (body.name !== undefined) label = payeeLabel(body.name);
      details = bankDetails(body.bankCode, body.accountNumber);
    } catch (error) {
      return invalid(error);
    }
    const current = await deps.store.inWorkspace(member.workspaceId, async (tx) => {
      const old = await tx.one(id);
      if (old === null) return { kind: "not_found" } as const;
      if (old.status === "disabled") return { kind: "replaced" } as const;
      if (await tx.sameDetails(id, details.bankCode, details.accountNumber)) {
        return { kind: "same_details" } as const;
      }
      return { kind: "ok", old } as const;
    });
    if (current.kind !== "ok") return current;
    const checked = await checkName(deps.nameCheck, details.bankCode, details.accountNumber);
    if (checked.kind !== "found") return checked;
    const now = deps.clock.now();
    return deps.store.inWorkspace(member.workspaceId, async (tx) => {
      const added = await tx.add({
        label: label ?? current.old.label,
        ...details,
        verifiedName: checked.name,
        addedBy: member.userId,
        replaces: id,
      });
      // Someone replaced it in between, or the details belong to another payee.
      if (added.kind === "duplicate") return added;
      return { kind: "saved", payee: await view(tx, added.payee, now) };
    });
  };
}
