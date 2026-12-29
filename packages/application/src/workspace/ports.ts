/**
 * Ports for a person's own workspace (ADR 0018, 4.2): who they are, the
 * workspace's settings, onboarding, pausing the agent, and the activity log.
 */
import type { AgentId, Instant, WorkspaceId } from "@ase/domain";
import type { MemberRole } from "../member/ports";
import type { ExecTransaction } from "../rails/ports";
import type { RulesTransaction } from "../rules/ports";

export const AUDIENCES = ["household", "founder", "business"] as const;
export type Audience = (typeof AUDIENCES)[number];

export interface PersonMembership {
  readonly workspaceId: WorkspaceId;
  readonly workspaceName: string;
  readonly role: MemberRole;
  /** Only approvers have one, in kobo. */
  readonly approvalLimitMinor: bigint | null;
}

export interface PersonProfile {
  readonly email: string | null;
  readonly name: string | null;
}

/** Reads that run before a workspace is chosen, for the person themself. */
export interface PersonDirectory {
  memberships(userId: string): Promise<readonly PersonMembership[]>;
  profile(userId: string): Promise<PersonProfile | null>;
}

export interface WorkspaceInfo {
  readonly id: WorkspaceId;
  readonly name: string;
  readonly audience: Audience | null;
  readonly mode: "sandbox" | "live";
  readonly onboardedAt: Instant | null;
  /** A live payment has settled: the audience is fixed (rule 3). */
  readonly hasSettledLive: boolean;
}

export interface PauseState {
  readonly paused: boolean;
  /** Null while paused until someone resumes, or when not paused. */
  readonly until: Instant | null;
  readonly since: Instant | null;
}

export type OnboardingAnswer = string | readonly string[] | boolean;

export interface ActivityRow {
  readonly seq: bigint;
  readonly at: Instant;
  readonly actorKind: "user" | "agent" | "system";
  readonly actorId: string | null;
  /** The person's or agent's name, when known. */
  readonly actorName: string | null;
  readonly action: string;
  readonly subjectId: string | null;
  readonly details: Readonly<Record<string, unknown>>;
}

export interface WorkspaceTransaction {
  info(): Promise<WorkspaceInfo>;
  pauseState(at: Instant): Promise<PauseState>;
  rename(name: string): Promise<void>;
  /** False when the database refused: the audience is fixed. */
  setAudience(audience: Audience): Promise<boolean>;
  /** Sets the audience, the answers and onboarded_at together. */
  onboard(
    audience: Audience,
    answers: Readonly<Record<string, OnboardingAnswer>>,
    at: Instant,
  ): Promise<void>;
  /**
   * The agent setup is for: the workspace's oldest that isn't the payments
   * desk. Null when it has none yet.
   */
  setupAgent(): Promise<AgentId | null>;
  /** The rules, in this same transaction, so setup and its limits save together. */
  readonly rules: RulesTransaction;
  /** The naira balance, in this same transaction. */
  readonly wallet: Pick<ExecTransaction, "lockWallet" | "balance" | "post">;
  /** A pause event; `until` null means until someone resumes. */
  pause(userId: string, until: Instant | null, at: Instant): Promise<void>;
  resume(userId: string, at: Instant): Promise<void>;
  /** Newest first, strictly before `beforeSeq` when given. */
  activity(beforeSeq: bigint | null, limit: number): Promise<readonly ActivityRow[]>;
}

export interface WorkspaceStore {
  /**
   * One transaction inside the workspace, acting for `actorUserId`, so the
   * activity log records who did it (ADR 0018, assumption 1).
   */
  inWorkspace<T>(
    workspaceId: WorkspaceId,
    actorUserId: string,
    fn: (tx: WorkspaceTransaction) => Promise<T>,
  ): Promise<T>;
}
