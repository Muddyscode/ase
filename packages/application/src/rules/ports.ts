/**
 * Ports for a workspace's rules (ADR 0018, 4.4): the approval ladder and the
 * agents' mandates. Both are versioned: an edit is a new version.
 */
import type {
  AgentId,
  ApprovalLadder,
  Instant,
  LadderSettings,
  Mandate,
  MandateId,
  WorkspaceId,
} from "@ase/domain";

/** One mandate version with what the domain Mandate doesn't carry. */
export interface MandateRecord {
  readonly mandate: Mandate;
  /** Rule 13: may pay between 22:00 and 06:00 without a person. */
  readonly allowNight: boolean;
  readonly createdAt: Instant;
}

export interface AgentMandates {
  readonly agentId: AgentId;
  readonly agentName: string;
  /** Newest first. Never empty. */
  readonly versions: readonly MandateRecord[];
}

export interface RulesTransaction {
  /** The newest ladder. Every workspace has one (migration 0022). */
  ladder(): Promise<ApprovalLadder>;
  addLadder(version: number, settings: LadderSettings, by: string): Promise<ApprovalLadder>;
  /** Every agent with a mandate, oldest agent first. */
  mandates(): Promise<readonly AgentMandates[]>;
  /** Any version, by its id, inside this workspace. */
  mandateById(id: MandateId): Promise<MandateRecord | null>;
  /** The newest version number for this agent. */
  newestVersion(agentId: AgentId): Promise<number>;
  /** Saves the next version. The database gives it its id. */
  addMandate(next: Mandate, allowNight: boolean): Promise<MandateRecord>;
}

export interface RulesStore {
  inWorkspace<T>(
    workspaceId: WorkspaceId,
    actorUserId: string,
    fn: (tx: RulesTransaction) => Promise<T>,
  ): Promise<T>;
}
