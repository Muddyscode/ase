"use server";

import { v1 } from "@ase/contracts";
import { revalidatePath } from "next/cache";
import { currentWorkspace, workspaceApi } from "../../_lib/member-api";
import { limitToMinor } from "./roles";

/**
 * Screen 49's server actions. The workspace comes from the signed-in person,
 * and the API decides again: only owners change people (rule 5), a
 * workspace always keeps an owner (rule 6), a household keeps its shape
 * (rule 9).
 */

export type PeopleResult = { readonly ok: true } | { readonly ok: false; readonly message: string };

const NO_WORKSPACE = { ok: false, message: "Sign in to a workspace first." } as const;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function roleAndLimit(
  role: string,
  limit: string,
): { role: v1.Role; approvalLimit: { minor: string; currency: "NGN" } | null } | string {
  const parsed = v1.role.safeParse(role);
  if (!parsed.success) return "Choose a role.";
  if (parsed.data !== "approver") return { role: parsed.data, approvalLimit: null };
  const minor = limitToMinor(limit);
  if (minor === null) return "An approver needs a limit in whole naira, such as 250,000.";
  return { role: parsed.data, approvalLimit: { minor, currency: "NGN" } };
}

export async function changeRole(
  userId: string,
  role: string,
  limit: string,
): Promise<PeopleResult> {
  if (!UUID.test(userId)) return { ok: false, message: "This person is no longer here." };
  const body = roleAndLimit(role, limit);
  if (typeof body === "string") return { ok: false, message: body };
  const current = await currentWorkspace();
  if (current === null) return NO_WORKSPACE;
  const r = await workspaceApi.setMember(current.workspace.id, userId, body);
  if (!r.ok) return { ok: false, message: r.message };
  revalidatePath("/app/people");
  // Changing your own role changes what the bar shows.
  revalidatePath("/app", "layout");
  return { ok: true };
}

export async function removePerson(userId: string): Promise<PeopleResult> {
  if (!UUID.test(userId)) return { ok: false, message: "This person is no longer here." };
  const current = await currentWorkspace();
  if (current === null) return NO_WORKSPACE;
  const r = await workspaceApi.removeMember(current.workspace.id, userId);
  if (!r.ok) return { ok: false, message: r.message };
  revalidatePath("/app/people");
  return { ok: true };
}

export async function revokeInvitation(id: string): Promise<PeopleResult> {
  if (!UUID.test(id)) return { ok: false, message: "This invitation is no longer here." };
  const current = await currentWorkspace();
  if (current === null) return NO_WORKSPACE;
  const r = await workspaceApi.revokeInvitation(current.workspace.id, id);
  if (!r.ok) return { ok: false, message: r.message };
  revalidatePath("/app/people");
  return { ok: true };
}

export type InviteState =
  | { readonly kind: "idle" }
  | {
      readonly kind: "invited";
      readonly seq: number;
      readonly email: string;
      readonly link: string;
      readonly expiresAt: string;
    }
  | {
      readonly kind: "failed";
      readonly seq: number;
      readonly message: string;
      readonly typed: { readonly email: string; readonly role: string; readonly limit: string };
    };

let seq = 0;

/**
 * The answer holds the join link once. Invitations are not emailed yet
 * (ADR 0018, assumption 5), so the owner sends the link themselves.
 */
export async function invitePerson(_prev: InviteState, form: FormData): Promise<InviteState> {
  const get = (n: string) => {
    const v = form.get(n);
    return typeof v === "string" ? v : "";
  };
  const typed = { email: get("email").slice(0, 254), role: get("role"), limit: get("limit") };
  seq += 1;
  const fail = (message: string): InviteState => ({ kind: "failed", seq, message, typed });
  const email = typed.email.trim().toLowerCase();
  if (!/^[^\s@]{1,64}@[^\s@]{1,255}\.[^\s@]{2,}$/.test(email)) {
    return fail("Enter the email address they sign in with.");
  }
  const body = roleAndLimit(typed.role, typed.limit);
  if (typeof body === "string") return fail(body);
  const current = await currentWorkspace();
  if (current === null) return fail(NO_WORKSPACE.message);
  const r = await workspaceApi.invite(current.workspace.id, { email, ...body });
  if (!r.ok) return fail(r.message);
  revalidatePath("/app/people");
  return {
    kind: "invited",
    seq,
    email: r.value.invitation.email,
    link: r.value.link,
    expiresAt: r.value.invitation.expiresAt,
  };
}
