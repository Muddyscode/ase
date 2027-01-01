/**
 * Ports for answering held payments (ADR 0018, 4.5; ADR 0016 rules 7, 8,
 * 11, 18 and 19; migration 0023).
 */
import type {
  Answerer,
  ApprovalAnswer,
  GivenAnswer,
  Instant,
  IntentId,
  WorkspaceId,
} from "@ase/domain";
import type { ApprovalTransaction } from "../agent/ports";
import type { StoredDecision, StoredIntent } from "../ports";

/** One answer as stored, with when it was given. */
export interface StoredAnswer extends GivenAnswer {
  readonly reason: string | null;
  readonly createdAt: Instant;
}

/** A payment and what the approval rules need to know about it. */
export interface HeldPaymentRecord {
  readonly intent: StoredIntent;
  readonly agentName: string;
  /** Null: the agent prepared it. */
  readonly preparedBy: string | null;
  /** The supplier's bill it pays (ADR 0021), or null. */
  readonly bill?: { readonly recordedBy: string; readonly supplierStopped: boolean } | null;
  /** In kobo: the amount for naira, the locked price for dollars, else null. */
  readonly nairaMinor: bigint | null;
  /**
   * In kobo: what the newest quote says it is worth, locked or not. Lets the
   * inbox show a dollar payment before approving locks its price.
   */
  readonly quotedNairaMinor: bigint | null;
  /** Oldest first. */
  readonly answers: readonly StoredAnswer[];
}

export interface ApprovalsTransaction extends ApprovalTransaction {
  /** This person's role and limit in the workspace; null if not a member. */
  answerer(userId: string): Promise<Answerer | null>;
  /** The newest ladder's single-approver maximum, in kobo. */
  singleApproverMax(): Promise<bigint>;
  /** Any status. */
  held(id: IntentId): Promise<HeldPaymentRecord | null>;
  /**
   * Payments awaiting approval, oldest first (they expire first), at most
   * `limit`; with `after`, the ones that follow that payment.
   */
  waiting(limit: number, after: IntentId | null): Promise<readonly HeldPaymentRecord[]>;
  addAnswer(input: {
    readonly intentId: IntentId;
    readonly userId: string;
    readonly step: 1 | 2;
    readonly answer: ApprovalAnswer;
    readonly reason: string | null;
    readonly signedInAt: Instant;
  }): Promise<void>;
  /**
   * awaiting_approval -> rejected, with the person's block decision and the
   * reason the agent sees. False, nothing written, if it moved first.
   */
  reject(id: IntentId, decision: StoredDecision, userId: string, reason: string): Promise<boolean>;
}

export interface ApprovalsStore {
  inWorkspace<T>(
    workspaceId: WorkspaceId,
    fn: (tx: ApprovalsTransaction) => Promise<T>,
  ): Promise<T>;
}
