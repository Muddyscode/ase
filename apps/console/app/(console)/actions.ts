"use server";

import type { v1 } from "@ase/contracts";
import { revalidatePath } from "next/cache";
import { consoleApi, requireSession, settle, isError } from "../_lib/console-api";
import { centsFromUsd, koboFromNaira, ngn } from "../_lib/format";
import type { Done } from "./ActionForm";

/**
 * Every console write. Each one names the console session; the API checks
 * it, applies the rule and writes the action log in the same transaction
 * (rule 47). These functions only read the form and say what happened.
 */

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const text = (form: FormData, name: string) => {
  const v = form.get(name);
  return typeof v === "string" ? v.trim() : "";
};
const fail = (error: string): Done => ({ error, ok: null });
const done = (ok: string): Done => ({ error: null, ok });

export async function decideSandboxRequest(_prev: Done, form: FormData): Promise<Done> {
  const id = text(form, "id");
  const decision = text(form, "decision");
  const note = text(form, "note");
  if (!UUID.test(id)) return fail("That request is not in the list any more. Reload the page.");
  if (note.length > 500) return fail("Keep the note under 500 characters.");
  const api = consoleApi(await requireSession());
  if (decision === "approve") {
    const out = settle(await api.approveSandbox(id));
    if (isError(out)) return fail(out.error);
    revalidatePath("/requests");
    return done(out.created ? "Approved. Their sandbox is ready." : "Already approved.");
  }
  if (decision === "reject") {
    const out = settle(await api.rejectSandbox(id, note === "" ? null : note));
    if (isError(out)) return fail(out.error);
    revalidatePath("/requests");
    return done("Turned down.");
  }
  return fail("Choose approve or turn down.");
}

export async function changeSandbox(_prev: Done, form: FormData): Promise<Done> {
  const id = text(form, "workspaceId");
  const step = text(form, "step");
  if (!UUID.test(id)) return fail("That sandbox is not in the list any more. Reload the page.");
  const api = consoleApi(await requireSession());
  if (step === "limit") {
    const limit = Number(text(form, "dailyLimit"));
    if (!Number.isInteger(limit) || limit < 1 || limit > 500) {
      return fail("The daily limit is a whole number from 1 to 500.");
    }
    const out = settle(await api.sandboxLimit(id, limit));
    if (isError(out)) return fail(out.error);
    revalidatePath("/people");
    return done(`Daily limit is now ${limit}.`);
  }
  if (step === "pause" || step === "resume" || step === "remove") {
    const out = settle(await api.sandbox(id, step));
    if (isError(out)) return fail(out.error);
    revalidatePath("/people");
    return done({ pause: "Paused.", resume: "Running again.", remove: "Removed." }[step]);
  }
  return fail("Choose what to change.");
}

export async function changeClaude(_prev: Done, form: FormData): Promise<Done> {
  const step = text(form, "step");
  const api = consoleApi(await requireSession());
  if (step === "limit") {
    const cents = centsFromUsd(text(form, "monthlyLimit"));
    if (cents === null) return fail("Enter an amount from $0 to $10,000, like 25 or 12.50.");
    const out = settle(await api.setClaude({ monthlyLimitCents: cents }));
    if (isError(out)) return fail(out.error);
    revalidatePath("/claude");
    return done("Monthly limit saved.");
  }
  if (step === "checks-on" || step === "checks-off") {
    const out = settle(await api.setClaude({ checksEnabled: step === "checks-on" }));
    if (isError(out)) return fail(out.error);
    revalidatePath("/claude");
    return done(
      step === "checks-on" ? "Sandboxes reach Claude again." : "Sandboxes no longer reach Claude.",
    );
  }
  return fail("Choose what to change.");
}

export async function decideKeyRequest(_prev: Done, form: FormData): Promise<Done> {
  const id = text(form, "id");
  const decision = text(form, "decision");
  const note = text(form, "note");
  const workspaceId = text(form, "workspaceId");
  if (!UUID.test(id)) return fail("That request is not in the list any more. Reload the page.");
  if (note.length > 500) return fail("Keep the note under 500 characters.");
  const api = consoleApi(await requireSession());
  if (decision === "approve") {
    if (workspaceId !== "" && !UUID.test(workspaceId)) {
      return fail("The workspace id is a uuid, like the ones on the Workspaces page.");
    }
    const out = settle(
      await api.approveKey(id, {
        ...(workspaceId === "" ? {} : { workspaceId }),
        ...(note === "" ? {} : { note }),
      }),
    );
    if (isError(out)) return fail(out.error);
    revalidatePath("/keys");
    return done("Approved. An owner or developer of that workspace can now make the key.");
  }
  if (decision === "reject") {
    if (note === "") return fail("Say why, in a line.");
    const out = settle(await api.rejectKey(id, note));
    if (isError(out)) return fail(out.error);
    revalidatePath("/keys");
    return done("Turned down.");
  }
  return fail("Choose approve or turn down.");
}

const AUDIENCES = ["household", "founder", "business"] as const;

export async function changePlan(_prev: Done, form: FormData): Promise<Done> {
  const audience = AUDIENCES.find((a) => a === text(form, "audience"));
  if (audience === undefined) return fail("That plan is not in the list. Reload the page.");
  const monthlyKobo = koboFromNaira(text(form, "monthlyPrice"));
  const feeKobo = koboFromNaira(text(form, "perPaymentFee"));
  const reason = text(form, "reason");
  if (monthlyKobo === null || feeKobo === null) {
    return fail("Enter each price in naira, from ₦0 to ₦10,000,000, like 15000 or 50.");
  }
  if (reason === "") return fail("Say why, in a line. It goes in the activity log.");
  if (reason.length > 500) return fail("Keep the reason under 500 characters.");
  const out = settle(
    await consoleApi(await requireSession()).setPlan(audience, { monthlyKobo, feeKobo, reason }),
  );
  if (isError(out)) return fail(out.error);
  revalidatePath("/plans");
  return done(
    `Saved: ${ngn(out.monthlyPrice.minor)} a month and ${ngn(out.perPaymentFee.minor)} a paid payment, from the next invoice.`,
  );
}

export interface Opened {
  readonly error: string | null;
  readonly payment: v1.ConsoleOpenedPaymentResponse | null;
}

/**
 * Opening one payment's amount and payee (Michael, 21 December). The
 * reason goes to the activity log with the operator's name before the API
 * answers; nothing is opened without one.
 */
export async function openPayment(_prev: Opened, form: FormData): Promise<Opened> {
  const id = text(form, "id");
  const reason = text(form, "reason");
  if (!UUID.test(id)) {
    return { error: "That payment is not in the list any more. Reload the page.", payment: null };
  }
  if (reason.length < 10) {
    return {
      error:
        "Say why you need to see it, in a line of 10 characters or more. It goes in the activity log.",
      payment: null,
    };
  }
  if (reason.length > 500) return { error: "Keep the reason under 500 characters.", payment: null };
  const out = settle(await consoleApi(await requireSession()).openPayment(id, reason));
  if (isError(out)) return { error: out.error, payment: null };
  return { error: null, payment: out };
}
