"use server";

import { revalidatePath } from "next/cache";
import { currentWorkspace, workspaceApi } from "../../_lib/member-api";
import { isPeriod, typedToMinor } from "./amounts";

/**
 * Screens 50 and 26's server actions. The workspace comes from the signed-in
 * person, never the browser. These check what was typed so the answer is in
 * plain words; the API checks everything again, and only owners can save.
 */

function text(form: FormData, name: string, max: number): string {
  const v = form.get(name);
  return typeof v === "string" ? v.slice(0, max) : "";
}

function fieldIn(details: unknown): string | null {
  if (typeof details !== "object" || details === null || !("field" in details)) return null;
  return typeof details.field === "string" ? details.field : null;
}

let seq = 0;
const next = () => (seq += 1);
const NO_WORKSPACE = "Sign in to a workspace first.";

// --- The ladder (screen 50) ---------------------------------------------------

export type LadderField = "singleApproverMax" | "timezone" | "bankChangeHoldHours";

export interface LadderTyped {
  readonly singleApproverMax: string;
  readonly timezone: string;
  readonly bankChangeHoldHours: string;
}

export type LadderState =
  | { readonly kind: "idle" }
  | { readonly kind: "saved"; readonly seq: number; readonly version: number }
  | {
      readonly kind: "failed";
      readonly seq: number;
      readonly message: string;
      readonly field: LadderField | null;
      readonly typed: LadderTyped;
    };

function ladderFailed(typed: LadderTyped, message: string, field: LadderField | null): LadderState {
  return { kind: "failed", seq: next(), message, field, typed };
}

const LADDER_FIELDS: readonly string[] = ["singleApproverMax", "timezone", "bankChangeHoldHours"];

export async function saveLadder(_prev: LadderState, form: FormData): Promise<LadderState> {
  const typed: LadderTyped = {
    singleApproverMax: text(form, "singleApproverMax", 40),
    timezone: text(form, "timezone", 64),
    bankChangeHoldHours: text(form, "bankChangeHoldHours", 8),
  };
  const minor = typedToMinor(typed.singleApproverMax);
  if (minor === null || minor === "0") {
    return ladderFailed(typed, "Type an amount in naira, such as 5,000,000.", "singleApproverMax");
  }
  if (typed.timezone.trim() === "") {
    return ladderFailed(typed, "Choose the time zone for the night window.", "timezone");
  }
  const hours = Number(typed.bankChangeHoldHours.trim());
  if (!Number.isInteger(hours) || hours < 24 || hours > 168) {
    return ladderFailed(
      typed,
      "Hold new bank details for 24 to 168 hours, in whole hours.",
      "bankChangeHoldHours",
    );
  }
  const current = await currentWorkspace();
  if (current === null) return ladderFailed(typed, NO_WORKSPACE, null);
  const r = await workspaceApi.putLadder(current.workspace.id, {
    singleApproverMax: { minor, currency: "NGN" },
    timezone: typed.timezone.trim(),
    bankChangeHoldHours: hours,
  });
  if (!r.ok) {
    const f = fieldIn(r.details);
    return ladderFailed(
      typed,
      r.message,
      f !== null && LADDER_FIELDS.includes(f) ? (f as LadderField) : null,
    );
  }
  revalidatePath("/app/rules");
  return { kind: "saved", seq: next(), version: r.value.version };
}

// --- One agent's rule set (screen 26) ----------------------------------------

export type MandateField =
  "purpose" | "period" | "budget" | "singleCap" | "approvalThreshold" | "maxRequestsPerHour";

export interface MandateTyped {
  readonly purpose: string;
  readonly period: string;
  readonly budget: string;
  readonly singleCap: string;
  readonly approvalThreshold: string;
  readonly maxRequestsPerHour: string;
  readonly allowNight: boolean;
}

export type MandateState =
  | { readonly kind: "idle" }
  | { readonly kind: "saved"; readonly seq: number; readonly version: number }
  | {
      readonly kind: "failed";
      readonly seq: number;
      readonly message: string;
      readonly field: MandateField | null;
      /** True when someone else saved first: the page must be reloaded. */
      readonly stale: boolean;
      readonly typed: MandateTyped;
    };

function mandateFailed(
  typed: MandateTyped,
  message: string,
  field: MandateField | null,
  stale = false,
): MandateState {
  return { kind: "failed", seq: next(), message, field, stale, typed };
}

/** The API's names for a field, to the form's. */
const API_FIELD: Record<string, MandateField> = {
  purpose: "purpose",
  period: "period",
  periodBudget: "budget",
  budget: "budget",
  singlePaymentCap: "singleCap",
  singleCap: "singleCap",
  approvalThreshold: "approvalThreshold",
  maxRequestsPerHour: "maxRequestsPerHour",
};

export async function saveMandate(_prev: MandateState, form: FormData): Promise<MandateState> {
  const typed: MandateTyped = {
    purpose: text(form, "purpose", 600),
    period: text(form, "period", 10),
    budget: text(form, "budget", 40),
    singleCap: text(form, "singleCap", 40),
    approvalThreshold: text(form, "approvalThreshold", 40),
    maxRequestsPerHour: text(form, "maxRequestsPerHour", 8),
    allowNight: form.get("allowNight") === "on",
  };
  const id = text(form, "mandateId", 40);
  const currency = text(form, "currency", 3);
  if (!/^[0-9a-f-]{36}$/i.test(id) || (currency !== "NGN" && currency !== "USD")) {
    return mandateFailed(typed, "This rule set is no longer here. Reload the page.", null);
  }
  const purpose = typed.purpose.trim().replace(/\s+/g, " ");
  if (purpose === "" || purpose.length > 500) {
    return mandateFailed(typed, "Say what the agent is for, in up to 500 characters.", "purpose");
  }
  if (!isPeriod(typed.period)) {
    return mandateFailed(typed, "Choose a day, a week or a month.", "period");
  }
  const money = currency === "NGN" ? "₦" : "$";
  const budget = typedToMinor(typed.budget);
  if (budget === null || budget === "0") {
    return mandateFailed(typed, `Type the budget in ${money}, more than zero.`, "budget");
  }
  const singleCap = typedToMinor(typed.singleCap);
  if (singleCap === null || singleCap === "0") {
    return mandateFailed(typed, `Type the most for one payment, more than zero.`, "singleCap");
  }
  const threshold = typedToMinor(typed.approvalThreshold);
  if (threshold === null) {
    return mandateFailed(
      typed,
      "Type an amount, or 0 to ask about every payment.",
      "approvalThreshold",
    );
  }
  if (BigInt(singleCap) > BigInt(budget)) {
    return mandateFailed(typed, "One payment can't be more than the whole budget.", "singleCap");
  }
  if (BigInt(threshold) > BigInt(singleCap)) {
    return mandateFailed(
      typed,
      "The point where a person approves can't be above the most for one payment.",
      "approvalThreshold",
    );
  }
  const perHour = Number(typed.maxRequestsPerHour.trim());
  if (!Number.isInteger(perHour) || perHour < 1 || perHour > 10_000) {
    return mandateFailed(typed, "Allow 1 to 10,000 requests an hour.", "maxRequestsPerHour");
  }

  const current = await currentWorkspace();
  if (current === null) return mandateFailed(typed, NO_WORKSPACE, null);
  const r = await workspaceApi.putMandate(current.workspace.id, id, {
    purpose,
    period: typed.period,
    budget: { minor: budget, currency },
    singleCap: { minor: singleCap, currency },
    approvalThreshold: { minor: threshold, currency },
    maxRequestsPerHour: perHour,
    allowNight: typed.allowNight,
  });
  if (!r.ok) {
    if (r.status === 409) {
      revalidatePath("/app/rules", "layout");
      return mandateFailed(typed, r.message, null, true);
    }
    const f = fieldIn(r.details);
    return mandateFailed(typed, r.message, f === null ? null : (API_FIELD[f] ?? null));
  }
  revalidatePath("/app/rules", "layout");
  return { kind: "saved", seq: next(), version: r.value.version };
}
