"use server";

import { revalidatePath } from "next/cache";
import { currentWorkspace, workspaceApi } from "../../_lib/member-api";
import { accountNumberFrom, bankCodeFrom } from "./banks";

/**
 * Screen 59's server actions. The workspace comes from the signed-in person,
 * never the browser, and the API decides again who may manage payees and
 * runs the bank's name check before anything is saved.
 */

export type PayeeField = "name" | "bank" | "accountNumber";

/** What was typed, given back after a refusal so nothing has to be typed again. */
export interface PayeeTyped {
  readonly name: string;
  readonly bank: string;
  readonly otherBank: string;
  readonly accountNumber: string;
}

export type PayeeFormState =
  | { readonly kind: "idle" }
  | {
      readonly kind: "saved";
      readonly seq: number;
      readonly name: string;
      readonly verifiedName: string;
    }
  | {
      readonly kind: "failed";
      readonly seq: number;
      readonly message: string;
      readonly field: PayeeField | null;
      readonly typed: PayeeTyped;
    };

function text(form: FormData, name: string): string {
  const v = form.get(name);
  return typeof v === "string" ? v : "";
}

function fieldOf(details: unknown): PayeeField | null {
  if (typeof details !== "object" || details === null || !("field" in details)) return null;
  const f = details.field;
  if (f === "bankCode") return "bank";
  return f === "name" || f === "accountNumber" ? f : null;
}

function typedIn(form: FormData): PayeeTyped {
  return {
    name: text(form, "name").slice(0, 100),
    bank: text(form, "bank").slice(0, 10),
    otherBank: text(form, "otherBank").slice(0, 10),
    accountNumber: text(form, "accountNumber").slice(0, 20),
  };
}

let seq = 0;
function failed(typed: PayeeTyped, message: string, field: PayeeField | null): PayeeFormState {
  seq += 1;
  return { kind: "failed", seq, message, field, typed };
}

type Body = { name: string; bankCode: string; accountNumber: string };

function read(typed: PayeeTyped): Body | PayeeFormState {
  const name = typed.name.trim().replace(/\s+/g, " ");
  if (name === "") return failed(typed, "Give the payee a name, up to 100 characters.", "name");
  const bankCode = bankCodeFrom(typed.bank, typed.otherBank);
  if (bankCode === null) return failed(typed, "Choose the bank, or type its code.", "bank");
  const accountNumber = accountNumberFrom(typed.accountNumber);
  if (accountNumber === null) {
    return failed(typed, "An account number has 10 digits.", "accountNumber");
  }
  return { name, bankCode, accountNumber };
}

function saved(v: { name: string; verifiedName: string }): PayeeFormState {
  seq += 1;
  return { kind: "saved", seq, name: v.name, verifiedName: v.verifiedName };
}

const NO_WORKSPACE = "Sign in to a workspace first.";

export async function addPayee(_prev: PayeeFormState, form: FormData): Promise<PayeeFormState> {
  const typed = typedIn(form);
  const body = read(typed);
  if ("kind" in body) return body;
  const current = await currentWorkspace();
  if (current === null) return failed(typed, NO_WORKSPACE, null);
  const r = await workspaceApi.addPayee(current.workspace.id, body);
  if (!r.ok) return failed(typed, r.message, fieldOf(r.details));
  revalidatePath("/app/payees");
  return saved(r.value);
}

/** New bank details for a payee. The API makes a new payee and holds it (rule 13). */
export async function changePayee(_prev: PayeeFormState, form: FormData): Promise<PayeeFormState> {
  const typed = typedIn(form);
  const payeeId = text(form, "payeeId");
  if (!/^[0-9a-f-]{36}$/i.test(payeeId)) {
    return failed(typed, "This payee is no longer here. Reload the page.", null);
  }
  const body = read(typed);
  if ("kind" in body) return body;
  const current = await currentWorkspace();
  if (current === null) return failed(typed, NO_WORKSPACE, null);
  const r = await workspaceApi.changePayee(current.workspace.id, payeeId, body);
  if (!r.ok) return failed(typed, r.message, fieldOf(r.details));
  revalidatePath("/app/payees");
  return saved(r.value);
}
