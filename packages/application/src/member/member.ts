/**
 * What a person can do (ADR 0013).
 *
 *   authenticateMember  a sign-in token to a member of one workspace
 *   listInbox           held intents, newest first
 *   getIntentDetail     the story of one payment
 *   rejectIntent        a person says no, with a reason the agent sees
 *   memberAction        the first answer to an Idempotency-Key, kept
 *   expireHeldIntents   held intents older than 24 hours expire (Q4 a)
 */
import { IntentId, instant, type Instant, type WorkspaceId } from "@ase/domain";
import type { Clock } from "../ports";
import type { ExecutionStore, StoredAttempt, StoredCard, StoredSettlement } from "../rails/ports";
import type {
  DecisionRecord,
  ExpiryStore,
  InboxCursor,
  InboxItem,
  IntentFailure,
  Member,
  MemberDirectory,
  MemberStore,
  StoredAction,
  TokenVerifier,
} from "./ports";
import type { StoredIntent } from "../ports";

/** Q4 (a): a held intent waits a day for a person, then expires. */
export const APPROVAL_TTL_MS = 24 * 60 * 60 * 1000;
export const INBOX_PAGE_MAX = 50;
export const REJECT_REASON_MAX = 500;

// --- Sign-in ----------------------------------------------------------------

export type MemberAuthResult =
  | { readonly kind: "ok"; readonly member: Member }
  /** No token, or a token that does not check out. */
  | { readonly kind: "unauthenticated" }
  /** A good token for someone who is in no workspace. */
  | { readonly kind: "not_a_member" }
  /** The X-Workspace header names a workspace this person is not in. */
  | { readonly kind: "not_in_workspace" }
  /** In two or more workspaces and the request did not say which. */
  | { readonly kind: "ambiguous" };

/**
 * ADR 0018, Q3 (a): a person in more than one workspace names it in the
 * X-Workspace header. With no header, someone in exactly one workspace gets
 * that one, so a client that does not send the header keeps working.
 */
export function authenticateMember(deps: {
  readonly verifier: TokenVerifier;
  readonly directory: MemberDirectory;
}) {
  return async (
    token: string | null,
    workspace: WorkspaceId | null = null,
  ): Promise<MemberAuthResult> => {
    if (token === null || token.length === 0 || token.length > 8192) {
      return { kind: "unauthenticated" };
    }
    const userId = await deps.verifier.verify(token);
    if (userId === null) return { kind: "unauthenticated" };
    const rows = await deps.directory.workspacesOf(userId);
    if (rows.length === 0) return { kind: "not_a_member" };
    if (workspace !== null) {
      const wanted = workspace.toLowerCase();
      const row = rows.find((r) => r.workspaceId.toLowerCase() === wanted);
      if (row === undefined) return { kind: "not_in_workspace" };
      return { kind: "ok", member: { userId, workspaceId: row.workspaceId, role: row.role } };
    }
    const [first, second] = rows;
    if (first === undefined) return { kind: "not_a_member" };
    if (second !== undefined) return { kind: "ambiguous" };
    return { kind: "ok", member: { userId, workspaceId: first.workspaceId, role: first.role } };
  };
}

// --- Reading ----------------------------------------------------------------

export interface InboxPage {
  readonly items: readonly InboxItem[];
  /** Pass back to get the next page; null when there is none. */
  readonly next: InboxCursor | null;
}

export function listInbox(store: MemberStore) {
  return async (member: Member, after: InboxCursor | null, limit: number): Promise<InboxPage> => {
    const size = Math.min(Math.max(Math.trunc(limit), 1), INBOX_PAGE_MAX);
    // One extra row says whether another page exists.
    const rows = await store.inWorkspace(member.workspaceId, (tx) => tx.inbox(after, size + 1));
    const items = rows.slice(0, size);
    const last = items.at(-1);
    const next =
      rows.length > size && last !== undefined
        ? { createdAt: last.intent.createdAt, id: last.intent.id }
        : null;
    return { items, next };
  };
}

export interface IntentDetail {
  readonly intent: StoredIntent;
  readonly agentName: string;
  readonly decisions: readonly DecisionRecord[];
  readonly failure: IntentFailure | null;
  readonly cards: readonly StoredCard[];
  readonly attempts: readonly StoredAttempt[];
  readonly settlements: readonly StoredSettlement[];
}

export function getIntentDetail(deps: {
  readonly members: MemberStore;
  readonly execution: ExecutionStore;
}) {
  return async (member: Member, intentId: string): Promise<IntentDetail | null> => {
    const id = IntentId(intentId);
    const head = await deps.members.inWorkspace(member.workspaceId, async (tx) => {
      const intent = await tx.findIntentById(id);
      if (intent === null) return null;
      return {
        intent,
        agentName: (await tx.agentName(intent.agentId)) ?? "Unknown agent",
        decisions: await tx.decisions(id),
        failure: await tx.failure(id),
      };
    });
    if (head === null) return null;
    const rails = await deps.execution.inWorkspace(member.workspaceId, async (tx) => ({
      cards: await tx.cardsFor(id),
      attempts: await tx.attempts(id),
      settlements: await tx.settlements(id),
    }));
    return { ...head, ...rails };
  };
}

// --- Reject -----------------------------------------------------------------

export type RejectOutcome =
  | { readonly kind: "not_found" }
  | { readonly kind: "not_awaiting_approval"; readonly status: StoredIntent["status"] }
  | { readonly kind: "not_an_approver" }
  | { readonly kind: "bad_reason" }
  | { readonly kind: "rejected"; readonly intent: StoredIntent };

export function rejectIntent(store: MemberStore) {
  return async (member: Member, intentId: string, reason: string): Promise<RejectOutcome> => {
    const text = reason.trim();
    // Q5 (a): a reason is required; the agent is told it.
    if (text.length === 0 || text.length > REJECT_REASON_MAX) return { kind: "bad_reason" };
    const id = IntentId(intentId);
    return store.inWorkspace(member.workspaceId, async (tx): Promise<RejectOutcome> => {
      if (!(await tx.isApprover(member.userId))) return { kind: "not_an_approver" };
      const intent = await tx.findIntentById(id);
      if (intent === null) return { kind: "not_found" };
      if (intent.status !== "awaiting_approval" || intent.decision === null) {
        return { kind: "not_awaiting_approval", status: intent.status };
      }
      const decision = { outcome: "block" as const, checks: intent.decision.checks };
      if (!(await tx.reject(id, decision, member.userId, text))) {
        const now = await tx.findIntentById(id);
        return { kind: "not_awaiting_approval", status: now?.status ?? intent.status };
      }
      return { kind: "rejected", intent: { ...intent, status: "rejected", decision } };
    });
  };
}

// --- Idempotency for a person's writes --------------------------------------

export type ActionResult =
  | { readonly kind: "done"; readonly action: StoredAction; readonly replayed: boolean }
  /** The key was used before for a different request. */
  | { readonly kind: "key_reused" };

/**
 * Runs `run` once per (person, key). A retry with the same key and request
 * gets the first answer back, whoever finished first; a different request
 * under a used key is refused. The action itself must be safe to run twice
 * at the same moment (approve and reject are: each moves the status only
 * from awaiting_approval).
 */
export function memberAction(store: MemberStore) {
  return async (
    member: Member,
    key: string,
    requestHash: string,
    run: () => Promise<StoredAction>,
  ): Promise<ActionResult> => {
    const earlier = await store.inWorkspace(member.workspaceId, (tx) =>
      tx.findAction(member.userId, key),
    );
    if (earlier !== null) {
      return earlier.requestHash === requestHash
        ? { kind: "done", action: earlier, replayed: true }
        : { kind: "key_reused" };
    }
    const answer = await run();
    if (answer.requestHash !== requestHash) throw new Error("action answered another request");
    const kept = await store.inWorkspace(member.workspaceId, (tx) =>
      tx.saveAction(member.userId, key, answer),
    );
    if (kept.action.requestHash !== requestHash) return { kind: "key_reused" };
    return { kind: "done", action: kept.action, replayed: !kept.inserted };
  };
}

// --- Expiry -----------------------------------------------------------------

export interface ExpiryReport {
  readonly expired: number;
  /** Moved by a person between the listing and the update. */
  readonly skipped: number;
}

export function expireHeldIntents(deps: { readonly store: ExpiryStore; readonly clock: Clock }) {
  return async (limit = 100): Promise<ExpiryReport> => {
    const before: Instant = instant(deps.clock.now() - APPROVAL_TTL_MS);
    const due = await deps.store.due(before, limit);
    let expired = 0;
    for (const { id, workspaceId } of due) {
      if (await deps.store.expire(workspaceId, id, before)) expired += 1;
    }
    return { expired, skipped: due.length - expired };
  };
}
