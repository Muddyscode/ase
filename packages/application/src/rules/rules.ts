/**
 * The approval ladder and mandates (ADR 0018, 4.4; ADR 0016 rules 11 to 13).
 * Owners change them; every change is a new version, so what applied to a
 * past payment can always be read back.
 */
import {
  AmountOutOfRangeError,
  InvalidLadderError,
  InvalidMandateError,
  MandateId,
  instant,
  Money,
  ladderSettings,
  reviseMandate,
  type ApprovalLadder,
  type Currency,
  type Period,
} from "@ase/domain";
import type { Clock } from "../ports";
import type { Member } from "../member/ports";
import type { AgentMandates, MandateRecord, RulesStore } from "./ports";

const forbidden = { kind: "forbidden" } as const;
type Forbidden = typeof forbidden;
const isOwner = (m: Member) => m.role === "owner";

/** Any member reads the ladder. */
export function getLadder(deps: { readonly store: RulesStore }) {
  return async (member: Member): Promise<ApprovalLadder> =>
    deps.store.inWorkspace(member.workspaceId, member.userId, (tx) => tx.ladder());
}

export type PutLadderOutcome =
  | { readonly kind: "saved"; readonly ladder: ApprovalLadder }
  | Forbidden
  | { readonly kind: "invalid"; readonly field: string; readonly reason: string };

/**
 * Owners only. A new version; the old ones stay. A mandate is never loosened
 * by the ladder: the agent pays alone only under the mandate's approval
 * threshold, whatever the ladder says (rule 12).
 */
export function putLadder(deps: { readonly store: RulesStore }) {
  return async (
    member: Member,
    body: {
      readonly singleApproverMaxMinor: bigint;
      readonly timezone: string;
      readonly bankChangeHoldHours: number;
    },
  ): Promise<PutLadderOutcome> => {
    if (!isOwner(member)) return forbidden;
    let settings;
    try {
      settings = ladderSettings({
        singleApproverMax: Money.of(body.singleApproverMaxMinor, "NGN"),
        timezone: body.timezone,
        bankChangeHoldHours: body.bankChangeHoldHours,
      });
    } catch (error) {
      if (error instanceof InvalidLadderError) {
        return { kind: "invalid", field: error.field, reason: error.message };
      }
      if (error instanceof AmountOutOfRangeError) {
        return { kind: "invalid", field: "singleApproverMax", reason: error.message };
      }
      throw error;
    }
    return deps.store.inWorkspace(member.workspaceId, member.userId, async (tx) => {
      const current = await tx.ladder();
      const ladder = await tx.addLadder(current.version + 1, settings, member.userId);
      return { kind: "saved", ladder } as const;
    });
  };
}

export type ListMandatesOutcome =
  { readonly kind: "listed"; readonly items: readonly AgentMandates[] } | Forbidden;

/** Owners, approvers, payers and finance viewers. Not developers. */
export function listMandates(deps: { readonly store: RulesStore }) {
  return async (member: Member): Promise<ListMandatesOutcome> => {
    if (member.role === "developer") return forbidden;
    return deps.store.inWorkspace(member.workspaceId, member.userId, async (tx) => ({
      kind: "listed" as const,
      items: await tx.mandates(),
    }));
  };
}

export interface MandateChange {
  readonly purpose: string;
  readonly period: Period;
  readonly currency: Currency;
  readonly budgetMinor: bigint;
  readonly singleCapMinor: bigint;
  readonly approvalThresholdMinor: bigint;
  readonly maxRequestsPerHour: number;
  readonly allowNight: boolean;
}

export type PutMandateOutcome =
  | { readonly kind: "saved"; readonly record: MandateRecord }
  | Forbidden
  | { readonly kind: "not_found" }
  /** `{id}` is not the newest version: someone changed it since. */
  | { readonly kind: "stale"; readonly newestVersion: number }
  | { readonly kind: "revoked" }
  | { readonly kind: "invalid"; readonly field: string; readonly reason: string };

/**
 * Owners only. A new version of the mandate whose newest version is `id`.
 * The payee rules and time window carry over. A revoked mandate stays
 * revoked: editing it would quietly let the agent spend again.
 */
export function putMandate(deps: { readonly store: RulesStore; readonly clock: Clock }) {
  return async (member: Member, id: string, change: MandateChange): Promise<PutMandateOutcome> => {
    if (!isOwner(member)) return forbidden;
    const now = deps.clock.now();
    return deps.store.inWorkspace(member.workspaceId, member.userId, async (tx) => {
      const found = await tx.mandateById(MandateId(id));
      if (found === null) return { kind: "not_found" } as const;
      const current = found.mandate;
      // One rule set per currency: `{id}` must be the newest of its own currency.
      const newest = await tx.newestVersion(current.agentId, current.currency);
      if (newest !== current.version) return { kind: "stale", newestVersion: newest } as const;
      if (current.revokedAt !== null) return { kind: "revoked" } as const;
      // A rule set keeps its currency: moving it would leave two in one currency.
      if (change.currency !== current.currency) {
        return {
          kind: "invalid",
          field: "currency",
          reason: `this rule set is in ${current.currency}; its currency can't change`,
        } as const;
      }
      const overall = await tx.newestOverall(current.agentId);
      const floor = Math.max(now, current.activeFrom);
      let next;
      try {
        // The id is a placeholder for the checks; the database gives the real one.
        next = reviseMandate(
          current,
          {
            purpose: change.purpose,
            period: change.period,
            currency: change.currency,
            periodBudget: Money.of(change.budgetMinor, change.currency),
            singlePaymentCap: Money.of(change.singleCapMinor, change.currency),
            approvalThreshold: Money.of(change.approvalThresholdMinor, change.currency),
            maxRequestsPerHour: change.maxRequestsPerHour,
          },
          MandateId("pending"),
          // A version scheduled to start later in the same currency stays the
          // floor (migrations 0007 and 0039); another currency's schedule does not
          // hold this one back. The number still counts across both.
          instant(floor),
          (overall?.version ?? current.version) + 1,
        );
      } catch (error) {
        if (error instanceof InvalidMandateError) {
          return { kind: "invalid", field: error.field, reason: error.message } as const;
        }
        if (error instanceof AmountOutOfRangeError) {
          return { kind: "invalid", field: "amount", reason: error.message } as const;
        }
        throw error;
      }
      return { kind: "saved", record: await tx.addMandate(next, change.allowNight) } as const;
    });
  };
}
