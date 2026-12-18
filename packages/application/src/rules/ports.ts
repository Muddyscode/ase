/**
 * Ports for a workspace's rules (ADR 0018, 4.4): the approval ladder and the
 * agents' mandates. Both are versioned: an edit is a new version.
 */
import type {
  AgentId,
  ApprovalLadder,
  Currency,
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

/** One rule set: an agent's versions in one currency. The desk has two. */
export interface AgentMandates {
  readonly agentId: AgentId;
  readonly agentName: string;
  /** Newest first, all in one currency. Never empty. */
  readonly versions: readonly MandateRecord[];
}

export interface RulesTransaction {
  /** The newest ladder. Every workspace has one (migration 0022). */
  ladder(): Promise<ApprovalLadder>;
  addLadder(version: number, settings: LadderSettings, by: string): Promise<ApprovalLadder>;
  /** Every rule set, oldest agent first, then by currency. */
  mandates(): Promise<readonly AgentMandates[]>;
  /** Any version, by its id, inside this workspace. */
  mandateById(id: MandateId): Promise<MandateRecord | null>;
  /** The newest version number of this agent's rule set in `currency`, 0 if none. */
  newestVersion(agentId: AgentId, currency: Currency): Promise<number>;
  /**
   * The agent's newest version in any currency: the next version is one above
   * it. Its start time does not bind another currency (migration 0039). null if
   * none.
   */
  newestOverall(
    agentId: AgentId,
  ): Promise<{ readonly version: number; readonly activeFrom: Instant } | null>;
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
