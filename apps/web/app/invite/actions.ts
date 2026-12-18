"use server";

import { inviteApi } from "../_lib/member-api";
import { isToken } from "./token";

export type AcceptResult =
  | { readonly kind: "joined" }
  /** Not signed in, or the session ended. */
  | { readonly kind: "signed_out" }
  /** Used, revoked, expired, or for another email (rule 10). */
  | { readonly kind: "invalid"; readonly message: string }
  | { readonly kind: "failed"; readonly message: string };

/**
 * Joins the workspace the invitation names. The API checks everything: the
 * token, that it is open, and that the signed-in email is the invited one.
 */
export async function acceptInvitation(token: string): Promise<AcceptResult> {
  if (!isToken(token)) {
    return {
      kind: "invalid",
      message: "This invitation link is incomplete. Ask the owner for a new one.",
    };
  }
  const r = await inviteApi.accept(token);
  if (r.ok) return { kind: "joined" };
  if (r.status === 401) return { kind: "signed_out" };
  if (r.status === 410 || r.status === 422) {
    return {
      kind: "invalid",
      message:
        r.status === 410
          ? r.message
          : "This invitation can't be used. Ask the owner for a new one.",
    };
  }
  return { kind: "failed", message: r.message };
}
