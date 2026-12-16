/**
 * Ports for people: sign-in, the inbox, one intent's story, reject, and the
 * expiry of held intents (ADR 0013).
 */
import type { AgentId, Instant, IntentId, Outcome, WorkspaceId } from "@ase/domain";
import type { DecisionCheck } from "@ase/domain";
import type { StoredDecision, StoredIntent } from "../ports";

/** The five roles (ADR 0016, rule 5; migration 0021). */
export const MEMBER_ROLES = ["owner", "approver", "payer", "finance_viewer", "developer"] as const;
export type MemberRole = (typeof MEMBER_ROLES)[number];

export interface Member {
  readonly userId: string;
  readonly workspaceId: WorkspaceId;
  readonly role: MemberRole;
}

/**
 * Checks a sign-in access token: signature, expiry, issuer, audience. The
 * user id (`sub`, a uuid) if it is good, null for anything else. Never
 * throws for a bad token.
 */
export interface TokenVerifier {
  verify(token: string): Promise<string | null>;
}

/** The one lookup made before the workspace is known (migration 0018). */
export interface MemberDirectory {
  workspacesOf(
    userId: string,
  ): Promise<readonly { readonly workspaceId: WorkspaceId; readonly role: MemberRole }[]>;
}

/** One decision row: the engine's, or a person's. */
export interface DecisionRecord {
  readonly outcome: Outcome;
  readonly checks: readonly DecisionCheck[];
  /** "engine", or the user id of the person who decided. */
  readonly decidedBy: string;
  /** A person's note or reason; null for the engine. */
  readonly reason: string | null;
  readonly decidedAt: Instant;
}

/** Why an intent failed or ended without paying (intent_failures). */
export interface IntentFailure {
  readonly code: string;
  readonly message: string;
  readonly createdAt: Instant;
}

export interface InboxItem {
  readonly intent: StoredIntent;
  readonly agentName: string;
}

/** Position in the inbox, newest first. */
export interface InboxCursor {
  readonly createdAt: Instant;
  readonly id: IntentId;
}

/** A person's earlier answer to one Idempotency-Key. */
export interface StoredAction {
  readonly requestHash: string;
  readonly httpStatus: number;
  readonly response: Readonly<Record<string, unknown>>;
}

export interface MemberTransaction {
  /** Held intents, newest first, strictly after `after` when given. */
  inbox(after: InboxCursor | null, limit: number): Promise<readonly InboxItem[]>;
  findIntentById(id: IntentId): Promise<StoredIntent | null>;
  agentName(agentId: AgentId): Promise<string | null>;
  /** Every decision on the intent, oldest first. */
  decisions(id: IntentId): Promise<readonly DecisionRecord[]>;
  failure(id: IntentId): Promise<IntentFailure | null>;
  /** Whether this user is an owner or approver of the workspace. */
  isApprover(userId: string): Promise<boolean>;
  /**
   * awaiting_approval -> rejected, with a person's block decision and their
   * reason kept as the failure the agent sees. False, and nothing written,
   * if the intent is no longer awaiting approval.
   */
  reject(id: IntentId, decision: StoredDecision, userId: string, reason: string): Promise<boolean>;
  findAction(userId: string, key: string): Promise<StoredAction | null>;
  /**
   * Keeps the first answer to a key. Returns what is stored after the call,
   * and whether it is this call's (false: an earlier call stored first).
   */
  saveAction(
    userId: string,
    key: string,
    action: StoredAction,
  ): Promise<{ readonly action: StoredAction; readonly inserted: boolean }>;
}

export interface MemberStore {
  inWorkspace<T>(workspaceId: WorkspaceId, fn: (tx: MemberTransaction) => Promise<T>): Promise<T>;
}

/** The worker's view for expiring held intents (ADR 0013, 2.6). */
export interface ExpiryStore {
  /** Held intents created before `before`, across workspaces, oldest first. */
  due(
    before: Instant,
    limit: number,
  ): Promise<readonly { readonly id: IntentId; readonly workspaceId: WorkspaceId }[]>;
  /**
   * Inside the intent's workspace: awaiting_approval -> expired if it was
   * created before `before`, with the failure recorded. False if it moved
   * first (a person decided in the meantime).
   */
  expire(workspaceId: WorkspaceId, id: IntentId, before: Instant): Promise<boolean>;
}
