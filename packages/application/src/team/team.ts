/**
 * The team (ADR 0018, 4.3; ADR 0016 rules 5 to 10). Who may do what is
 * decided here; the database holds the shape (one owner at least, the
 * household's one owner and one approver) and refuses anything that slips by.
 */
import type { Member, MemberRole } from "../member/ports";
import type { Audience, PersonDirectory } from "../workspace/ports";
import type {
  AcceptOutcome,
  InvitationAcceptor,
  InvitationTokens,
  OpenInvitation,
  TeamMember,
  TeamStore,
} from "./ports";

const forbidden = { kind: "forbidden" } as const;
type Forbidden = typeof forbidden;
const isOwner = (m: Member) => m.role === "owner";

/**
 * A household has one owner and at most one approver, and no other roles
 * (migration 0021). `roles` is every role the workspace would hold.
 */
export function householdShapeOk(audience: Audience | null, roles: readonly MemberRole[]): boolean {
  if (audience !== "household") return true;
  const count = (r: MemberRole) => roles.filter((x) => x === r).length;
  return (
    count("owner") <= 1 &&
    count("approver") <= 1 &&
    roles.every((r) => r === "owner" || r === "approver")
  );
}

export interface TeamView {
  readonly members: readonly TeamMember[];
}

/** Any member. Only owners see emails. */
export function listMembers(deps: { readonly store: TeamStore }) {
  return async (member: Member): Promise<TeamView> =>
    deps.store.inWorkspace(member.workspaceId, member.userId, async (tx) => {
      const members = await tx.members();
      return {
        members: isOwner(member) ? members : members.map((m) => ({ ...m, email: null })),
      };
    });
}

export type ChangeMemberOutcome =
  | { readonly kind: "changed"; readonly member: TeamMember }
  | Forbidden
  | { readonly kind: "not_found" }
  | { readonly kind: "last_owner" }
  | { readonly kind: "household_shape" };

export function changeMember(deps: { readonly store: TeamStore }) {
  return async (
    member: Member,
    userId: string,
    change: { readonly role: MemberRole; readonly approvalLimitMinor: bigint | null },
  ): Promise<ChangeMemberOutcome> => {
    if (!isOwner(member)) return forbidden;
    return deps.store.inWorkspace(member.workspaceId, member.userId, async (tx) => {
      const members = await tx.members();
      const target = members.find((m) => m.userId === userId);
      if (target === undefined) return { kind: "not_found" } as const;
      const owners = members.filter((m) => m.role === "owner").length;
      if (target.role === "owner" && change.role !== "owner" && owners === 1) {
        return { kind: "last_owner" } as const;
      }
      const roles = members.map((m) => (m.userId === userId ? change.role : m.role));
      if (!householdShapeOk(await tx.audience(), roles)) {
        return { kind: "household_shape" } as const;
      }
      const limit = change.role === "approver" ? change.approvalLimitMinor : null;
      await tx.changeMember(userId, change.role, limit);
      return {
        kind: "changed",
        member: { ...target, role: change.role, approvalLimitMinor: limit },
      } as const;
    });
  };
}

export type RemoveMemberOutcome =
  | { readonly kind: "removed" }
  | Forbidden
  | { readonly kind: "not_found" }
  | { readonly kind: "last_owner" };

export function removeMember(deps: { readonly store: TeamStore }) {
  return async (member: Member, userId: string): Promise<RemoveMemberOutcome> => {
    if (!isOwner(member)) return forbidden;
    return deps.store.inWorkspace(member.workspaceId, member.userId, async (tx) => {
      const members = await tx.members();
      const target = members.find((m) => m.userId === userId);
      if (target === undefined) return { kind: "not_found" } as const;
      if (target.role === "owner" && members.filter((m) => m.role === "owner").length === 1) {
        return { kind: "last_owner" } as const;
      }
      await tx.removeMember(userId);
      return { kind: "removed" } as const;
    });
  };
}

export type ListInvitationsOutcome =
  { readonly kind: "listed"; readonly items: readonly OpenInvitation[] } | Forbidden;

export function listInvitations(deps: { readonly store: TeamStore }) {
  return async (member: Member): Promise<ListInvitationsOutcome> => {
    if (!isOwner(member)) return forbidden;
    return deps.store.inWorkspace(member.workspaceId, member.userId, async (tx) => ({
      kind: "listed" as const,
      items: await tx.openInvitations(),
    }));
  };
}

export type InviteOutcome =
  | { readonly kind: "invited"; readonly invitation: OpenInvitation; readonly token: string }
  | Forbidden
  | { readonly kind: "already_member" }
  | { readonly kind: "household_shape" };

/**
 * Invites someone by email. An open invitation to the same email is
 * revoked first (migration 0021), so the newest one is the one that works.
 */
export function invite(deps: { readonly store: TeamStore; readonly tokens: InvitationTokens }) {
  return async (
    member: Member,
    body: {
      readonly email: string;
      readonly role: MemberRole;
      readonly approvalLimitMinor: bigint | null;
    },
  ): Promise<InviteOutcome> => {
    if (!isOwner(member)) return forbidden;
    const email = body.email.trim().toLowerCase();
    return deps.store.inWorkspace(member.workspaceId, member.userId, async (tx) => {
      const members = await tx.members();
      if (members.some((m) => m.email?.toLowerCase() === email)) {
        return { kind: "already_member" } as const;
      }
      const others = (await tx.openInvitations()).filter((i) => i.email !== email);
      const roles = [...members.map((m) => m.role), ...others.map((i) => i.role), body.role];
      if (!householdShapeOk(await tx.audience(), roles)) {
        return { kind: "household_shape" } as const;
      }
      await tx.revokeOpenFor(email);
      const { token, hash } = deps.tokens.issue();
      const invitation = await tx.invite({
        email,
        role: body.role,
        approvalLimitMinor: body.role === "approver" ? body.approvalLimitMinor : null,
        tokenHash: hash,
        invitedBy: member.userId,
      });
      return { kind: "invited", invitation, token } as const;
    });
  };
}

export type RevokeInvitationOutcome =
  { readonly kind: "revoked" } | Forbidden | { readonly kind: "not_found" };

export function revokeInvitation(deps: { readonly store: TeamStore }) {
  return async (member: Member, id: string): Promise<RevokeInvitationOutcome> => {
    if (!isOwner(member)) return forbidden;
    return deps.store.inWorkspace(member.workspaceId, member.userId, async (tx) =>
      (await tx.revokeInvitation(id))
        ? ({ kind: "revoked" } as const)
        : ({ kind: "not_found" } as const),
    );
  };
}

/**
 * The signed-in person accepts with the token from their link. Their email
 * comes from their sign-in account, never from the request. Every refusal
 * answers the same, so the answer never says which check failed.
 */
export function acceptInvitation(deps: {
  readonly people: PersonDirectory;
  readonly acceptor: InvitationAcceptor;
}) {
  return async (
    userId: string,
    signedInEmail: string | null,
    token: string,
  ): Promise<AcceptOutcome> => {
    const email = (await deps.people.profile(userId))?.email ?? signedInEmail;
    if (email === null || email === "") return { kind: "invalid" };
    return deps.acceptor.accept(token, userId, email);
  };
}
