/**
 * Ports for sandbox access and the admin console (ADR 0014, 2.2; ADR 0015).
 * Every read across workspaces and every admin write goes through these;
 * the database checks the operator again on its side.
 */
import type { AgentId, Instant, WorkspaceId } from "@ase/domain";

/** A signed-in person: the user id, and the email the sign-in token carries. */
export interface Identity {
  readonly userId: string;
  readonly email: string | null;
  /**
   * When the person last signed in, from the token's amr claim; null when
   * the token doesn't say. Rule 18 reads it for large approvals.
   */
  readonly signedInAt?: Instant | null;
  /** When the token was issued (iat). */
  readonly issuedAt?: Instant;
  /**
   * How strongly the person signed in: aal2 after the authenticator-app
   * code, aal1 with the email link alone. The console needs aal2 (rule 45).
   */
  readonly aal?: "aal1" | "aal2" | null;
}

/** Like TokenVerifier.verify, but keeps the email (ADR 0015, rule 12a). */
export interface IdentityVerifier {
  identify(token: string): Promise<Identity | null>;
}

export type RequestStatus = "pending" | "approved" | "rejected";

export interface AccessRequestRow {
  readonly id: string;
  readonly status: RequestStatus;
  readonly createdAt: Instant;
  readonly decidedAt: Instant | null;
  readonly workspaceId: WorkspaceId | null;
}

export interface NewAccessRequest {
  readonly name: string;
  readonly building: string;
  readonly company: string | null;
}

export interface AccountStore {
  /** Records that the person was seen signed in. */
  seePerson(identity: Identity): Promise<void>;
  isOperator(userId: string): Promise<boolean>;
  latestRequest(userId: string): Promise<AccessRequestRow | null>;
  /** Null if the person already has a request waiting (the database's unique index). */
  insertRequest(identity: Identity, request: NewAccessRequest): Promise<AccessRequestRow | null>;
}

export interface Overview {
  readonly signedIn: number;
  readonly requests: number;
  readonly pending: number;
  readonly approved: number;
  readonly rejected: number;
  readonly sandboxes: number;
  readonly paused: number;
  readonly callsToday: number;
  readonly callsMonth: number;
  readonly inputTokensMonth: number;
  readonly outputTokensMonth: number;
  readonly costMonthMicroUsd: number;
  readonly sandboxCostMonthMicroUsd: number;
  readonly limitMicroUsd: number;
  readonly checksEnabled: boolean;
}

export interface QueueItem {
  readonly id: string;
  readonly email: string | null;
  readonly name: string;
  readonly building: string;
  readonly company: string | null;
  readonly status: RequestStatus;
  readonly note: string | null;
  readonly workspaceId: WorkspaceId | null;
  readonly createdAt: Instant;
  readonly decidedAt: Instant | null;
}

export type SandboxStatus = "active" | "paused" | "removed";

export interface SandboxRow {
  readonly workspaceId: WorkspaceId;
  readonly name: string;
  readonly ownerEmail: string | null;
  readonly createdAt: Instant;
  readonly status: SandboxStatus;
  readonly dailyLimit: number;
  readonly intentsToday: number;
  readonly intentsMonth: number;
  readonly claudeCallsMonth: number;
  readonly costMonthMicroUsd: number;
  readonly lastActivityAt: Instant | null;
}

export type SandboxAction = "pause" | "resume" | "limit" | "remove";

/** Every call names the operator; the database refuses anyone else. */
export interface AdminStore {
  overview(operator: string, dayStart: Instant, monthStart: Instant): Promise<Overview>;
  requests(operator: string, status: RequestStatus, limit: number): Promise<readonly QueueItem[]>;
  sandboxes(
    operator: string,
    dayStart: Instant,
    monthStart: Instant,
  ): Promise<readonly SandboxRow[]>;
  /** Throws a RequestNotWaitingError if the request was rejected, or the person joined a workspace meanwhile. */
  approve(
    operator: string,
    requestId: string,
    key: { readonly hash: string; readonly prefix: string },
  ): Promise<{ readonly workspaceId: WorkspaceId; readonly created: boolean } | null>;
  /** False if the request is not waiting. */
  reject(operator: string, requestId: string, note: string | null): Promise<boolean>;
  /** False if there is no such sandbox, or it was removed. */
  updateSandbox(
    operator: string,
    workspaceId: string,
    action: SandboxAction,
    limit: number | null,
  ): Promise<boolean>;
  updateSettings(
    operator: string,
    limitMicroUsd: number | null,
    checksEnabled: boolean | null,
  ): Promise<{ readonly limitMicroUsd: number; readonly checksEnabled: boolean }>;
}

export class RequestNotWaitingError extends Error {}

/** A new agent key: the key itself is shown once and never stored (ADR 0006). */
export interface MintedKey {
  readonly key: string;
  readonly prefix: string;
  readonly hash: string;
}

export interface KeyMinter {
  mint(): MintedKey;
}

export interface AgentSummary {
  readonly id: AgentId;
  readonly name: string;
  readonly status: "active" | "paused";
  readonly keyPrefix: string;
  readonly keyCreatedAt: Instant;
}

export interface AgentKeyStore {
  /** The agents of the workspace, oldest first. */
  agents(workspaceId: WorkspaceId): Promise<readonly AgentSummary[]>;
  /** Null unless the user owns the agent's workspace and it is live or an active sandbox. */
  replaceKey(
    userId: string,
    agentId: string,
    key: { readonly hash: string; readonly prefix: string },
  ): Promise<{ readonly keyCreatedAt: Instant } | null>;
}

export interface SandboxState {
  readonly kind: "live" | "sandbox";
  readonly status: SandboxStatus | null;
  readonly dailyLimit: number | null;
  readonly intentsToday: number;
}

export interface SandboxStore {
  state(workspaceId: WorkspaceId, dayStart: Instant): Promise<SandboxState | null>;
}
