"use server";

import { IDEMPOTENCY_KEY } from "../_lib/settings";
import { memberApi, type ApiResult } from "../_lib/member-api";

export type DecisionResult =
  | { readonly ok: true; readonly status: string }
  | {
      readonly ok: false;
      readonly code: string;
      readonly message: string;
      readonly retry: boolean;
    };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Words a person reads when the money rules refuse an approval (ADR 0013). */
const REFUSED: Record<string, string> = {
  no_mandate: "The mandate behind this request no longer exists, so it cannot be approved.",
  mandate_changed:
    "The mandate changed after this was asked, so it cannot be approved as it stands.",
  agent_paused: "This agent is paused. Resume it on the Agents page, then grant again.",
  payee_unavailable:
    "The payee was removed or its bank details changed after this was asked. Decline it and ask again.",
  locked_price_moved:
    "The naira price has moved too far since the first approval. Decline this payment and have the agent ask again.",
  over_budget: "Approving this would go over the mandate's budget.",
  price_changed:
    "The naira price moved since this was asked. The card now shows the new price: look at it, and grant again if it still makes sense.",
  rate_unavailable:
    "No naira rate is available right now, so nothing was approved. Try again in a few minutes.",
};

function answer(r: ApiResult<{ status: string }>): DecisionResult {
  if (r.ok) return { ok: true, status: r.value.status };
  // Only a lost answer is safe to retry, and only with the same key.
  const retry = r.status === 0 || r.status >= 500;
  if (r.code === "decision_refused") {
    const details = typeof r.details === "object" && r.details !== null ? r.details : {};
    const relock = "relock" in details ? String(details.relock) : "";
    const reason =
      relock === "rate_unavailable" ? relock : "reason" in details ? String(details.reason) : "";
    return { ok: false, code: r.code, message: REFUSED[reason] ?? r.message, retry: false };
  }
  return { ok: false, code: r.code, message: r.message, retry };
}

function badInput(id: string, key: string): DecisionResult | null {
  if (!UUID.test(id) || !IDEMPOTENCY_KEY.test(key)) {
    return {
      ok: false,
      code: "validation_failed",
      message: "This request is not valid.",
      retry: false,
    };
  }
  return null;
}

/**
 * The second tap. The key is made once in the browser per decision, so a
 * retry after a lost answer cannot approve twice: the API replays its first
 * answer to the same key.
 */
export async function approveIntent(id: string, key: string): Promise<DecisionResult> {
  const bad = badInput(id, key);
  if (bad !== null) return bad;
  // No revalidatePath: the page refreshes itself once the seal has closed,
  // so the person sees the decision land before the card leaves the list.
  return answer(await memberApi.approve(id, key));
}

export async function rejectIntent(
  id: string,
  key: string,
  reason: string,
): Promise<DecisionResult> {
  const bad = badInput(id, key);
  if (bad !== null) return bad;
  const trimmed = reason.trim();
  if (trimmed.length === 0 || trimmed.length > 500) {
    return {
      ok: false,
      code: "validation_failed",
      message: "Say why, in up to 500 characters.",
      retry: false,
    };
  }
  return answer(await memberApi.reject(id, key, trimmed));
}

export async function verifyChain(): Promise<
  | { ok: true; entries: number | null; problem: string | null; holds: boolean }
  | { ok: false; message: string }
> {
  const r = await memberApi.verify();
  if (!r.ok) return { ok: false, message: r.message };
  return { ok: true, holds: r.value.ok, entries: r.value.entries, problem: r.value.problem };
}
