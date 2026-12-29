"use server";

import { revalidatePath } from "next/cache";
import { currentWorkspace, workspaceApi } from "../../_lib/member-api";
import { typedToMinor } from "../rules/amounts";

/**
 * Screen 31's server actions. The workspace comes from the signed-in person,
 * never the browser, and the API decides again who may do each step: the
 * owner sets up (rule 12), the owner or a trusted approver answers, pauses,
 * resumes and stops (rules 3 and 11).
 */

export type RepeatField = "name" | "payee" | "amount" | "startsOn" | "ends";

/** What was typed, given back after a refusal so nothing has to be typed again. */
export interface RepeatTyped {
  readonly name: string;
  readonly payeeId: string;
  readonly amount: string;
  readonly every: string;
  readonly startsOn: string;
  readonly ends: string;
  readonly endsOn: string;
  readonly endsCount: string;
  /** The bank's name for a new payee, once the owner ticked that it is who they mean. */
  readonly confirmed: string;
}

export type RepeatFormState =
  | { readonly kind: "idle" }
  | {
      readonly kind: "saved";
      readonly seq: number;
      readonly name: string;
      readonly approved: boolean;
    }
  | {
      readonly kind: "failed";
      readonly seq: number;
      readonly message: string;
      readonly field: RepeatField | null;
      readonly typed: RepeatTyped;
    };

function text(form: FormData, name: string, max: number): string {
  const v = form.get(name);
  return typeof v === "string" ? v.slice(0, max) : "";
}

let seq = 0;
function failed(typed: RepeatTyped, message: string, field: RepeatField | null): RepeatFormState {
  seq += 1;
  return { kind: "failed", seq, message, field, typed };
}

const DAY = /^\d{4}-\d{2}-\d{2}$/;
const EVERY = new Set(["week", "month", "year"]);

type Ends =
  { kind: "never" } | { kind: "on_date"; on: string } | { kind: "after_count"; count: number };

function endsFrom(typed: RepeatTyped): Ends | string {
  switch (typed.ends) {
    case "never":
      return { kind: "never" };
    case "on_date":
      if (!DAY.test(typed.endsOn)) return "Pick the last day it may pay.";
      if (typed.endsOn < typed.startsOn) return "The last day comes before the first payment.";
      return { kind: "on_date", on: typed.endsOn };
    case "after_count": {
      if (!/^[0-9]{1,4}$/.test(typed.endsCount)) return "Say how many payments, 1 to 1,000.";
      const count = Number(typed.endsCount);
      if (count < 1 || count > 1000) return "Say how many payments, 1 to 1,000.";
      return { kind: "after_count", count };
    }
    default:
      return "Say how it ends.";
  }
}

/** The owner sets one up. A transfer to a saved payee, in naira (rules 1, 12 and 13). */
export async function setUpRepeating(
  _prev: RepeatFormState,
  form: FormData,
): Promise<RepeatFormState> {
  const typed: RepeatTyped = {
    name: text(form, "name", 60),
    payeeId: text(form, "payeeId", 40),
    amount: text(form, "amount", 30),
    every: text(form, "every", 10),
    startsOn: text(form, "startsOn", 10),
    ends: text(form, "ends", 12),
    endsOn: text(form, "endsOn", 10),
    endsCount: text(form, "endsCount", 6),
    confirmed: text(form, "confirmPayeeName", 100),
  };
  const name = typed.name.trim().replace(/\s+/g, " ");
  if (name === "") return failed(typed, "Give it a name, like Rent or School fees.", "name");
  if (typed.payeeId === "") return failed(typed, "Choose who it pays.", "payee");
  const minor = typedToMinor(typed.amount);
  if (minor === null || minor === "0") {
    return failed(typed, "Type the amount in naira, like 25,000.", "amount");
  }
  if (!EVERY.has(typed.every)) return failed(typed, "Choose how often it pays.", null);
  if (!DAY.test(typed.startsOn))
    return failed(typed, "Pick the day of the first payment.", "startsOn");
  const ends = endsFrom(typed);
  if (typeof ends === "string") return failed(typed, ends, "ends");

  const current = await currentWorkspace();
  if (current === null) return failed(typed, "Sign in again to set this up.", null);
  const r = await workspaceApi.setUpRepeating(current.workspace.id, {
    name,
    terms: {
      kind: "transfer",
      payeeId: typed.payeeId,
      amount: { minor, currency: "NGN" },
      every: typed.every as "week" | "month" | "year",
      startsOn: typed.startsOn,
      ends,
    },
    ...(typed.confirmed === "" ? {} : { confirmPayeeName: typed.confirmed }),
  });
  if (!r.ok) return failed(typed, r.message, null);
  revalidatePath("/app/repeating");
  revalidatePath("/app");
  seq += 1;
  return { kind: "saved", seq, name, approved: r.value.approved };
}

export type MoveResult = { readonly ok: true } | { readonly ok: false; readonly message: string };

type Move = "approve" | "decline" | "pause" | "resume" | "stop" | "confirm" | "pass";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** One step on one repeating payment. Nothing here moves money by itself. */
export async function moveRepeating(id: string, move: Move): Promise<MoveResult> {
  if (!UUID.test(id)) return { ok: false, message: "That repeating payment is not there." };
  const current = await currentWorkspace();
  if (current === null) return { ok: false, message: "Sign in again to do that." };
  const ws = current.workspace.id;
  const r =
    move === "approve" || move === "decline"
      ? await workspaceApi.answerRepeating(ws, id, move)
      : move === "pass"
        ? await workspaceApi.passRepeatingLimit(ws, id)
        : move === "confirm"
          ? await workspaceApi.moveRepeating(ws, id, "resume", true)
          : await workspaceApi.moveRepeating(ws, id, move);
  if (!r.ok) return { ok: false, message: r.message };
  revalidatePath("/app/repeating");
  revalidatePath("/app");
  return { ok: true };
}
