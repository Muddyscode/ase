"use server";

import { accountApi, workspaceApi } from "../_lib/member-api";
import { approverEmails, restore, toRequest } from "./_lib/flow";

export type Invited = { readonly email: string; readonly link: string };
export type NotInvited = { readonly email: string; readonly message: string };

export type FinishResult =
  | {
      readonly ok: true;
      /** The limits typed are the agent's rules now. False: the workspace has no agent yet. */
      readonly limitsApplied: boolean;
      /** Shown once to the owner: invitations are not emailed yet (ADR 0018, assumption 5). */
      readonly invited: readonly Invited[];
      readonly notInvited: readonly NotInvited[];
    }
  | { readonly ok: false; readonly message: string };

/**
 * The last tap on screen 45. Takes what the browser kept and checks every
 * answer again here, sends the answers once, then invites each approver.
 * The API applies the rules again; nothing here moves money.
 *
 * An approver's limit is the most for one payment from screen 44
 * (assumption for Michael: a co-founder or trusted person can approve
 * anything the agent itself may pay).
 */
export async function finishOnboarding(saved: string): Promise<FinishResult> {
  const state = restore(saved);
  const request = toRequest(state);
  if (request === null) {
    return { ok: false, message: "Some answers are missing. Go back and check each step." };
  }

  const who = await accountApi.get();
  if (!who.ok) return { ok: false, message: who.message };
  const membership = who.value.membership;
  if (membership === null || membership.role !== "owner") {
    return { ok: false, message: "Only the workspace owner can finish setting it up." };
  }

  const done = await workspaceApi.onboard(membership.workspaceId, request);
  if (!done.ok) {
    return {
      ok: false,
      message: done.code === "conflict" ? "This workspace is already set up." : done.message,
    };
  }

  const limit = request.answers["perPaymentCap"];
  const invited: Invited[] = [];
  const notInvited: NotInvited[] = [];
  for (const email of approverEmails(state.answers)) {
    if (typeof limit !== "string") {
      notInvited.push({ email, message: "No limit was set for approvers." });
      continue;
    }
    const r = await workspaceApi.invite(membership.workspaceId, {
      email,
      role: "approver",
      approvalLimit: { minor: limit, currency: "NGN" },
    });
    if (r.ok) invited.push({ email, link: r.value.link });
    else notInvited.push({ email, message: r.message });
  }
  return { ok: true, limitsApplied: done.value.limitsApplied, invited, notInvited };
}
