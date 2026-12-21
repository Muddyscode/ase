"use server";

import { revalidatePath } from "next/cache";
import { currentWorkspace, workspaceApi } from "../../_lib/member-api";
import { readMajor } from "./runway";

/**
 * Typing a balance for runway (unit 45). The workspace comes from the
 * signed-in person, never the browser, and the API decides again who may
 * type one: everyone who sees the money, not developers.
 */

export type BalanceFormState =
  | { readonly kind: "idle" }
  | { readonly kind: "saved"; readonly seq: number }
  | {
      readonly kind: "failed";
      readonly seq: number;
      readonly message: string;
      readonly typed: { readonly currency: string; readonly amount: string };
    };

let seq = 0;

function text(form: FormData, name: string): string {
  const v = form.get(name);
  return typeof v === "string" ? v.slice(0, 40) : "";
}

export async function saveBalance(
  _prev: BalanceFormState,
  form: FormData,
): Promise<BalanceFormState> {
  const typed = { currency: text(form, "currency"), amount: text(form, "amount") };
  const fail = (message: string): BalanceFormState => {
    seq += 1;
    return { kind: "failed", seq, message, typed };
  };
  if (typed.currency !== "NGN" && typed.currency !== "USD") return fail("Choose naira or dollars.");
  const minor = readMajor(typed.amount);
  if (minor === null) return fail("Type the balance as a number, like 1,500,000.00.");
  const current = await currentWorkspace();
  if (current === null) return fail("Sign in to a workspace first.");
  const r = await workspaceApi.typeBalance(current.workspace.id, {
    currency: typed.currency,
    amountMinor: minor.toString(),
  });
  if (!r.ok) return fail(r.message);
  revalidatePath("/app");
  seq += 1;
  return { kind: "saved", seq };
}
