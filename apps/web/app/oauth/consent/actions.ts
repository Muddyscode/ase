"use server";

import { oauthApi } from "../../_lib/member-api";
import { checkLimits, isRequestId } from "../../_lib/oauth-consent";

export interface ConsentState {
  /** Where the browser goes next: back to the app, with a code or a refusal. */
  readonly redirectTo: string | null;
  readonly error: string | null;
  readonly field: "workspace" | "budget" | "cap" | null;
  /** The request is gone (ended, used or expired): the page says start again. */
  readonly gone: boolean;
}

function text(form: FormData, name: string): string {
  const v = form.get(name);
  return typeof v === "string" ? v.trim() : "";
}

function failed(error: string, field: ConsentState["field"] = null): ConsentState {
  return { redirectTo: null, error, field, gone: false };
}

const GONE: ConsentState = {
  redirectTo: null,
  error: "This request is not waiting any more. Start again from the app.",
  field: null,
  gone: true,
};

/**
 * Allow or don't allow (unit 60 rules 1 to 4). The API decides; the checks
 * here only spare the person a trip. Both answers send the browser back to
 * the app, which is how OAuth tells it what happened.
 */
export async function answerConsent(_prev: ConsentState, form: FormData): Promise<ConsentState> {
  const requestId = text(form, "request");
  if (!isRequestId(requestId)) return GONE;

  if (text(form, "answer") === "deny") {
    const r = await oauthApi.deny(requestId);
    if (r.ok) return { redirectTo: r.value.redirectTo, error: null, field: null, gone: false };
    return r.status === 404 ? GONE : failed(r.message);
  }

  const workspaceId = text(form, "workspace");
  if (workspaceId === "") return failed("Pick the workspace it pays from.", "workspace");
  const limits = checkLimits(text(form, "budget"), text(form, "cap"));
  if (!limits.ok) return failed(limits.message, limits.field);

  const r = await oauthApi.approve(requestId, {
    workspaceId,
    budgetCents: limits.budgetCents,
    capCents: limits.capCents,
  });
  if (r.ok) return { redirectTo: r.value.redirectTo, error: null, field: null, gone: false };
  if (r.status === 404) return GONE;
  return failed(r.message);
}
