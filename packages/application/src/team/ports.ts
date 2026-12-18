/**
 * Ports for the team (ADR 0018, 4.3): the members of a workspace, their
 * roles and approval limits, and invitations.
 */
import type { Instant, WorkspaceId } from "@ase/domain";
import type { MemberRole } from "../member/ports";
import type { Audience } from "../workspace/ports";

export interface TeamMember {
  readonly userId: string;
  readonly name: string | null;
  readonly email: string | null;
  readonly role: MemberRole;
  /** Only approvers have one, in kobo. */
  readonly approvalLimitMinor: bigint | null;
  readonly joinedAt: Instant;
}

export interface OpenInvitation {
  readonly id: string;
  readonly email: string;
  readonly role: MemberRole;
  readonly approvalLimitMinor: bigint | null;
  readonly invitedBy: string;
  readonly createdAt: Instant;
  readonly expiresAt: Instant;
}

export interface NewInvitation {
  readonly email: string;
  readonly role: MemberRole;
  readonly approvalLimitMinor: bigint | null;
  /** sha256 of the token, hex. The token itself is never stored. */
  readonly tokenHash: string;
  readonly invitedBy: string;
}

export interface TeamTransaction {
  audience(): Promise<Audience | null>;
  members(): Promise<readonly TeamMember[]>;
  changeMember(userId: string, role: MemberRole, approvalLimitMinor: bigint | null): Promise<void>;
  removeMember(userId: string): Promise<void>;
  /** Not accepted, not revoked and not expired, oldest first. */
  openInvitations(): Promise<readonly OpenInvitation[]>;
  /** Revokes the open invitation for this email, if there is one. */
  revokeOpenFor(email: string): Promise<void>;
  invite(invitation: NewInvitation): Promise<OpenInvitation>;
  /** False when there is no open invitation with this id. */
  revokeInvitation(id: string): Promise<boolean>;
}

export interface TeamStore {
  /** One transaction inside the workspace, acting for `actorUserId`. */
  inWorkspace<T>(
    workspaceId: WorkspaceId,
    actorUserId: string,
    fn: (tx: TeamTransaction) => Promise<T>,
  ): Promise<T>;
}

/** Makes an invitation token and its hash (sha256, hex). */
export interface InvitationTokens {
  issue(): { readonly token: string; readonly hash: string };
}

export type AcceptOutcome =
  | { readonly kind: "accepted"; readonly workspaceId: WorkspaceId; readonly role: MemberRole }
  /** Wrong, expired, revoked or used token, another email, or already a member. */
  | { readonly kind: "invalid" };

export interface InvitationAcceptor {
  accept(token: string, userId: string, email: string): Promise<AcceptOutcome>;
}
