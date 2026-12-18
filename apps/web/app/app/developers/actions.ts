"use server";

import { revalidatePath } from "next/cache";
import { currentWorkspace, developerApi } from "../../_lib/member-api";
import { typedToMinor } from "../rules/amounts";
import { cleanUrl, isEvent, isScope, type Scope, type WebhookEvent } from "./words";

/**
 * Screens 30, 53 and 54's server actions. The workspace comes from the
 * signed-in person, never the browser. A key or a signing secret passes
 * through here once, on its way to the person's screen, and is never kept
 * or logged. These check what was typed so the answer is in plain words;
 * the API checks everything again.
 */

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const NO_WORKSPACE = "Sign in to a workspace first.";

let seq = 0;
const next = () => (seq += 1);

function text(form: FormData, name: string, max: number): string {
  const v = form.get(name);
  return typeof v === "string" ? v.slice(0, max) : "";
}

function fieldIn(details: unknown): string | null {
  if (typeof details !== "object" || details === null || !("field" in details)) return null;
  return typeof details.field === "string" ? details.field : null;
}

/** A key or a secret, shown once. */
export interface Revealed {
  readonly secret: string;
  readonly prefix: string;
  readonly keyId: string | null;
}

// --- Ask for a key (screen 30) ---------------------------------------------------------

export interface AskTyped {
  readonly purpose: string;
  readonly scopes: readonly Scope[];
}

export type AskState =
  | { readonly kind: "idle" }
  | { readonly kind: "asked"; readonly seq: number }
  | {
      readonly kind: "failed";
      readonly seq: number;
      readonly message: string;
      readonly field: "purpose" | "scopes" | null;
      readonly typed: AskTyped;
    };

export async function askForKey(_prev: AskState, form: FormData): Promise<AskState> {
  const scopes = form
    .getAll("scopes")
    .filter((s): s is Scope => typeof s === "string" && isScope(s));
  const typed: AskTyped = {
    purpose: text(form, "purpose", 1000).trim(),
    scopes: [...new Set(scopes)],
  };
  const failed = (message: string, field: "purpose" | "scopes" | null): AskState => ({
    kind: "failed",
    seq: next(),
    message,
    field,
    typed,
  });
  if (typed.purpose.length === 0)
    return failed("Say what the agent will do with the key.", "purpose");
  if (typed.scopes.length === 0)
    return failed("Choose at least one thing the key may do.", "scopes");

  const current = await currentWorkspace();
  if (current === null) return failed(NO_WORKSPACE, null);
  const r = await developerApi.ask(current.workspace.id, {
    purpose: typed.purpose.replace(/\s+/g, " "),
    environment: current.workspace.mode,
    scopes: [...typed.scopes],
  });
  if (!r.ok) return failed(r.message, fieldIn(r.details) === "purpose" ? "purpose" : null);
  revalidatePath("/app/developers", "layout");
  return { kind: "asked", seq: next() };
}

// --- Make the key from an approved request (screen 30) --------------------------------

export type MakeField = "agentId" | "limitPerPayment" | "limitPerDay" | "limitRequestsPerMinute";

export interface MakeTyped {
  readonly agentId: string;
  readonly limitPerPayment: string;
  readonly limitPerDay: string;
  readonly limitRequestsPerMinute: string;
}

export type MakeState =
  | { readonly kind: "idle" }
  | { readonly kind: "made"; readonly seq: number; readonly revealed: Revealed }
  | {
      readonly kind: "failed";
      readonly seq: number;
      readonly message: string;
      readonly field: MakeField | null;
      readonly typed: MakeTyped;
    };

/** Empty means no limit; anything else must be an amount above zero. */
function optionalMinor(
  typed: string,
): { readonly ok: true; readonly minor: string | null } | { readonly ok: false } {
  if (typed.trim() === "") return { ok: true, minor: null };
  const minor = typedToMinor(typed);
  return minor === null || minor === "0" ? { ok: false } : { ok: true, minor };
}

export async function makeKeyFromRequest(_prev: MakeState, form: FormData): Promise<MakeState> {
  const requestId = text(form, "requestId", 64);
  const typed: MakeTyped = {
    agentId: text(form, "agentId", 64),
    limitPerPayment: text(form, "limitPerPayment", 40),
    limitPerDay: text(form, "limitPerDay", 40),
    limitRequestsPerMinute: text(form, "limitRequestsPerMinute", 8),
  };
  const failed = (message: string, field: MakeField | null): MakeState => ({
    kind: "failed",
    seq: next(),
    message,
    field,
    typed,
  });
  if (!UUID.test(requestId)) return failed("This request isn't valid. Reload the page.", null);
  if (!UUID.test(typed.agentId)) return failed("Choose which agent holds the key.", "agentId");
  const paymentLimit = optionalMinor(typed.limitPerPayment);
  if (!paymentLimit.ok) {
    return failed("Type an amount above ₦0, or leave it empty for no limit.", "limitPerPayment");
  }
  const dayLimit = optionalMinor(typed.limitPerDay);
  if (!dayLimit.ok) {
    return failed("Type an amount above ₦0, or leave it empty for no limit.", "limitPerDay");
  }
  const perPayment = paymentLimit.minor;
  const perDay = dayLimit.minor;
  if (perDay !== null && perPayment !== null && BigInt(perDay) < BigInt(perPayment)) {
    return failed("The day's limit has to be at least the limit for one payment.", "limitPerDay");
  }
  const rpmTyped = typed.limitRequestsPerMinute.trim();
  const rpm = rpmTyped === "" ? null : Number(rpmTyped);
  if (rpm !== null && (!Number.isInteger(rpm) || rpm < 1 || rpm > 600)) {
    return failed(
      "Type a whole number from 1 to 600, or leave it empty.",
      "limitRequestsPerMinute",
    );
  }

  const current = await currentWorkspace();
  if (current === null) return failed(NO_WORKSPACE, null);
  const r = await developerApi.make(current.workspace.id, requestId, {
    agentId: typed.agentId,
    limitPerPayment: perPayment === null ? null : { minor: perPayment, currency: "NGN" },
    limitPerDay: perDay === null ? null : { minor: perDay, currency: "NGN" },
    limitRequestsPerMinute: rpm,
  });
  if (!r.ok) {
    const f = fieldIn(r.details);
    const field =
      f === "agentId" ||
      f === "limitPerPayment" ||
      f === "limitPerDay" ||
      f === "limitRequestsPerMinute"
        ? f
        : null;
    return failed(r.message, field);
  }
  // No revalidation: the request would leave the "ready" list and take the
  // new secret off the screen before it was copied.
  return {
    kind: "made",
    seq: next(),
    revealed: { secret: r.value.secret, prefix: r.value.key.prefix, keyId: r.value.key.id },
  };
}

// --- Rotate or revoke a key (screen 53) ------------------------------------------------

export type KeyActionResult =
  | { readonly ok: true; readonly revealed: Revealed | null }
  | { readonly ok: false; readonly message: string };

export async function rotateKey(keyId: string): Promise<KeyActionResult> {
  if (!UUID.test(keyId)) return { ok: false, message: "This key isn't valid." };
  const current = await currentWorkspace();
  if (current === null) return { ok: false, message: NO_WORKSPACE };
  const r = await developerApi.rotate(current.workspace.id, keyId);
  if (!r.ok) return { ok: false, message: r.message };
  // No revalidation here: it would redraw this page with the old key stopped
  // and take the new secret off the screen before it was copied. The pages
  // read fresh data when the person moves on.
  return {
    ok: true,
    revealed: { secret: r.value.secret, prefix: r.value.key.prefix, keyId: r.value.key.id },
  };
}

export async function revokeKey(keyId: string): Promise<KeyActionResult> {
  if (!UUID.test(keyId)) return { ok: false, message: "This key isn't valid." };
  const current = await currentWorkspace();
  if (current === null) return { ok: false, message: NO_WORKSPACE };
  const r = await developerApi.revoke(current.workspace.id, keyId);
  if (!r.ok) return { ok: false, message: r.message };
  revalidatePath("/app/developers", "layout");
  return { ok: true, revealed: null };
}

// --- Webhooks (screen 54) --------------------------------------------------------------

export interface WebhookTyped {
  readonly url: string;
  readonly events: readonly WebhookEvent[];
}

export type WebhookState =
  | { readonly kind: "idle" }
  | { readonly kind: "added"; readonly seq: number; readonly url: string; readonly secret: string }
  | {
      readonly kind: "failed";
      readonly seq: number;
      readonly message: string;
      readonly field: "url" | "events" | null;
      readonly typed: WebhookTyped;
    };

export async function addWebhook(_prev: WebhookState, form: FormData): Promise<WebhookState> {
  const events = form
    .getAll("events")
    .filter((e): e is WebhookEvent => typeof e === "string" && isEvent(e));
  const typed: WebhookTyped = { url: text(form, "url", 2000), events: [...new Set(events)] };
  const failed = (message: string, field: "url" | "events" | null): WebhookState => ({
    kind: "failed",
    seq: next(),
    message,
    field,
    typed,
  });
  const url = cleanUrl(typed.url);
  if (url === null) {
    return failed(
      "Use a public https address with a host name, like https://example.com/hooks.",
      "url",
    );
  }
  if (typed.events.length === 0)
    return failed("Choose at least one thing to be told about.", "events");

  const current = await currentWorkspace();
  if (current === null) return failed(NO_WORKSPACE, null);
  const r = await developerApi.addWebhook(current.workspace.id, { url, events: [...typed.events] });
  if (!r.ok) return failed(r.message, fieldIn(r.details) === "url" ? "url" : null);
  revalidatePath("/app/developers", "layout");
  return { kind: "added", seq: next(), url: r.value.endpoint.url, secret: r.value.secret };
}

export async function disableWebhook(id: string): Promise<KeyActionResult> {
  if (!UUID.test(id)) return { ok: false, message: "This address isn't valid." };
  const current = await currentWorkspace();
  if (current === null) return { ok: false, message: NO_WORKSPACE };
  const r = await developerApi.disableWebhook(current.workspace.id, id);
  if (!r.ok) return { ok: false, message: r.message };
  revalidatePath("/app/developers", "layout");
  return { ok: true, revealed: null };
}
