/**
 * Who may answer a payment that waits for a person (ADR 0016, rules 7, 8,
 * 11 and 18). Pure: the caller reads the facts, this decides. Migration
 * 0023's trigger checks the same rules again, so a bug here can't let a
 * payment through that the rules forbid.
 */
import type { Instant } from "../time/instant";

/** Rule 18: above ₦5,000,000 an approval needs a recent sign-in. */
export const FRESH_SIGN_IN_ABOVE_MINOR = 500_000_000n;
export const FRESH_SIGN_IN_WINDOW_MS = 15 * 60 * 1000;

export type ApprovalAnswer = "approve" | "decline";

/** One answer already given. */
export interface GivenAnswer {
  readonly userId: string;
  readonly step: 1 | 2;
  readonly answer: ApprovalAnswer;
}

/** The person who would answer. */
export interface Answerer {
  readonly userId: string;
  readonly role: "owner" | "approver" | "payer" | "finance_viewer" | "developer";
  /** Approvers only, in kobo. */
  readonly limitMinor: bigint | null;
}

export interface HeldPayment {
  /** What it is worth in kobo; null for a dollar payment with no locked price. */
  readonly nairaMinor: bigint | null;
  /** Null: the agent prepared it. */
  readonly preparedBy: string | null;
  /** The supplier's bill it pays, if it pays one (ADR 0021). */
  readonly bill?: { readonly recordedBy: string; readonly supplierStopped: boolean } | null;
  readonly answers: readonly GivenAnswer[];
}

/** How many yeses a payment needs (rule 11). Unknown worth: assume two. */
export function stepsNeeded(nairaMinor: bigint | null, singleApproverMaxMinor: bigint): 1 | 2 {
  return nairaMinor === null || nairaMinor > singleApproverMaxMinor ? 2 : 1;
}

export type NextStep =
  | { readonly kind: "declined" }
  | { readonly kind: "complete" }
  /** Step 1 above the single-approver maximum: the owner answers first. */
  | { readonly kind: "open"; readonly step: 1 | 2; readonly ownerOnly: boolean };

export function nextStep(payment: HeldPayment, singleApproverMaxMinor: bigint): NextStep {
  if (payment.answers.some((a) => a.answer === "decline")) return { kind: "declined" };
  const needed = stepsNeeded(payment.nairaMinor, singleApproverMaxMinor);
  const approved = payment.answers.filter((a) => a.answer === "approve").length;
  if (approved >= needed) return { kind: "complete" };
  const step = approved === 0 ? 1 : 2;
  // With no price yet the size is unknown, so anyone may answer step 1: only
  // a decline can pass (an approve needs the price), as in the 0023 trigger.
  const ownerOnly = payment.nairaMinor !== null && needed === 2 && step === 1;
  return { kind: "open", step, ownerOnly };
}

export type AnswerRefusal =
  /** Not an owner or approver. */
  | "not_an_approver"
  /** Rule 7. */
  | "prepared_it"
  /** They recorded the bill, and aren't an owner below the two-person line. */
  | "recorded_it"
  /** An owner stopped the supplier after this payment was asked for. */
  | "supplier_stopped"
  /** Already answered this payment (step 2 needs a second person). */
  | "already_answered"
  /** Rule 11: above the single-approver maximum the owner answers first. */
  | "owner_first"
  /** Rule 8. */
  | "above_limit"
  /** A dollar payment whose price isn't locked: nothing to approve yet. */
  | "no_price"
  /** Rule 18. */
  | "fresh_sign_in"
  | "declined"
  | "complete";

export type AnswerCheck =
  | { readonly kind: "ok"; readonly step: 1 | 2; readonly completes: boolean }
  | { readonly kind: "refused"; readonly why: AnswerRefusal };

/**
 * Whether this person may give this answer now. `signedInAt` is when they
 * last signed in, from their token; null when the token doesn't say.
 */
export function checkAnswer(input: {
  readonly payment: HeldPayment;
  readonly answerer: Answerer;
  readonly answer: ApprovalAnswer;
  readonly singleApproverMaxMinor: bigint;
  readonly signedInAt: Instant | null;
  readonly now: Instant;
}): AnswerCheck {
  const { payment, answerer, answer } = input;
  const refuse = (why: AnswerRefusal) => ({ kind: "refused", why }) as const;
  if (answerer.role !== "owner" && answerer.role !== "approver") return refuse("not_an_approver");
  if (payment.preparedBy !== null && payment.preparedBy === answerer.userId) {
    return refuse("prepared_it");
  }
  // ADR 0021, question 1: an owner could raise the supplier's allowance
  // anyway, so up to what one person may approve they answer their own bill.
  const bill = payment.bill ?? null;
  if (
    bill?.recordedBy === answerer.userId &&
    (answerer.role !== "owner" ||
      stepsNeeded(payment.nairaMinor, input.singleApproverMaxMinor) === 2)
  ) {
    return refuse("recorded_it");
  }
  const next = nextStep(payment, input.singleApproverMaxMinor);
  if (next.kind === "declined") return refuse("declined");
  if (next.kind === "complete") return refuse("complete");
  if (payment.answers.some((a) => a.userId === answerer.userId)) return refuse("already_answered");
  if (next.ownerOnly && answerer.role !== "owner") return refuse("owner_first");

  if (answer === "approve") {
    if (bill?.supplierStopped === true) return refuse("supplier_stopped");
    const naira = payment.nairaMinor;
    if (naira === null) return refuse("no_price");
    if (
      answerer.role === "approver" &&
      (answerer.limitMinor === null || answerer.limitMinor < naira)
    ) {
      return refuse("above_limit");
    }
    if (naira > FRESH_SIGN_IN_ABOVE_MINOR) {
      const fresh =
        input.signedInAt !== null &&
        input.signedInAt <= input.now &&
        input.now - input.signedInAt <= FRESH_SIGN_IN_WINDOW_MS;
      if (!fresh) return refuse("fresh_sign_in");
    }
  }
  const needed = stepsNeeded(payment.nairaMinor, input.singleApproverMaxMinor);
  return { kind: "ok", step: next.step, completes: answer === "approve" && next.step === needed };
}
