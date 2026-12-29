/**
 * The approvals inbox and answering a held payment (ADR 0018, 4.5).
 *
 *   listApprovals  payments waiting for this person, with the step they'd take
 *   answerPayment  approve or decline; the last yes moves the payment on
 *
 * The rules are in the domain (policy/approval). Migration 0023 checks them
 * again when the answer is written.
 */
import {
  IntentId,
  checkAnswer,
  instant,
  type AnswerRefusal,
  type ApprovalAnswer,
  type Instant,
  type Money,
  type WorkspaceId,
} from "@ase/domain";
import { approveHeld } from "../agent/agent-tools";
import type { RelockResult } from "../fx/relock-fx-quote";
import type { Member } from "../member/ports";
import type { Clock, StoredIntent } from "../ports";
import type { ApprovalsStore, ApprovalsTransaction, HeldPaymentRecord } from "./ports";

export const APPROVALS_PAGE_MAX = 100;
/** Pages read for one inbox: 1,000 waiting payments, far past any real queue. */
const APPROVALS_PAGES_MAX = 10;
export const DECLINE_REASON_MAX = 1000;
/** What the agent and the preparer read when a person declines without a reason. */
export const DEFAULT_DECLINE_MESSAGE = "Declined by a person.";

const isApproverRole = (m: Member) => m.role === "owner" || m.role === "approver";

export interface ApprovalItem {
  readonly payment: HeldPaymentRecord;
  readonly step: 1 | 2;
  /** Above ₦5,000,000: they'll be asked to sign in again before approving. */
  readonly needsFreshSignIn: boolean;
}

export type ListApprovalsOutcome =
  | { readonly kind: "listed"; readonly items: readonly ApprovalItem[] }
  | { readonly kind: "forbidden" };

/**
 * Owners and approvers. Only payments this person may approve now: not
 * ones they prepared or already answered, not above their limit, and not
 * a second step's payment the owner hasn't answered yet (rules 7, 8, 11).
 * Oldest first, because those expire first. Reads on past payments this
 * person can't approve, so other people's never push theirs off the list.
 */
export function listApprovals(deps: { readonly store: ApprovalsStore; readonly clock: Clock }) {
  return async (member: Member): Promise<ListApprovalsOutcome> => {
    if (!isApproverRole(member)) return { kind: "forbidden" };
    const now = deps.clock.now();
    return deps.store.inWorkspace(member.workspaceId, async (tx) => {
      const me = await tx.answerer(member.userId);
      if (me === null) return { kind: "forbidden" } as const;
      const max = await tx.singleApproverMax();
      const items: ApprovalItem[] = [];
      for await (const payment of waitingPayments(tx)) {
        if (items.length === APPROVALS_PAGE_MAX) break;
        const priced = atNewestQuote(payment);
        // A sign-in of "now" tells apart the payments that only need a fresh one.
        const check = checkAnswer({
          payment: priced,
          answerer: me,
          answer: "approve",
          singleApproverMaxMinor: max,
          signedInAt: now,
          now,
        });
        if (check.kind !== "ok") continue;
        const fresh = checkAnswer({
          payment: priced,
          answerer: me,
          answer: "approve",
          singleApproverMaxMinor: max,
          signedInAt: null,
          now,
        });
        items.push({
          payment,
          step: check.step,
          needsFreshSignIn: fresh.kind === "refused" && fresh.why === "fresh_sign_in",
        });
      }
      return { kind: "listed", items } as const;
    });
  };
}

async function* waitingPayments(tx: ApprovalsTransaction): AsyncGenerator<HeldPaymentRecord> {
  let after: IntentId | null = null;
  for (let page = 0; page < APPROVALS_PAGES_MAX; page++) {
    const batch: readonly HeldPaymentRecord[] = await tx.waiting(APPROVALS_PAGE_MAX, after);
    yield* batch;
    if (batch.length < APPROVALS_PAGE_MAX) return;
    after = batch.at(-1)?.intent.id ?? null;
  }
}

/**
 * A dollar payment's price is locked when someone approves it, so until
 * then the newest quote stands in for it.
 */
const atNewestQuote = (payment: HeldPaymentRecord): HeldPaymentRecord => ({
  ...payment,
  nairaMinor: payment.nairaMinor ?? payment.quotedNairaMinor,
});

export type AnswerOutcome =
  | { readonly kind: "not_found" }
  | { readonly kind: "not_awaiting_approval"; readonly status: StoredIntent["status"] }
  | { readonly kind: "refused"; readonly why: AnswerRefusal }
  | { readonly kind: "bad_reason" }
  /** Card payments: the dollar price moved; look again (ADR 0008, 2.7). */
  | { readonly kind: "price_changed"; readonly relock: RelockResult }
  | { readonly kind: "no_mandate" }
  | { readonly kind: "mandate_changed" }
  | { readonly kind: "agent_paused" }
  | { readonly kind: "payee_unavailable" }
  | { readonly kind: "over_budget"; readonly remaining: Money }
  /** `step` is the step this answer took. */
  | { readonly kind: "declined"; readonly intent: StoredIntent; readonly step: 1 | 2 }
  /** The owner said yes; a second person confirms (rule 11). */
  | { readonly kind: "awaiting_second"; readonly intent: StoredIntent; readonly step: 1 | 2 }
  | { readonly kind: "approved"; readonly intent: StoredIntent; readonly step: 1 | 2 };

/** Thrown inside the transaction so the answer row is rolled back with it. */
class Undo extends Error {
  constructor(readonly outcome: AnswerOutcome) {
    super("undo");
  }
}

/** From the person's sign-in token. */
export interface SessionTimes {
  /** When they last signed in (the token's amr); null when it doesn't say. */
  readonly signedInAt: Instant | null;
  /** When the token was issued: kept as proof when there is no sign-in time. */
  readonly issuedAt: Instant;
}

export interface AnswerDeps {
  readonly store: ApprovalsStore;
  readonly clock: Clock;
  readonly relock: (workspaceId: WorkspaceId, intentId: IntentId) => Promise<RelockResult>;
}

export function answerPayment(deps: AnswerDeps) {
  return async (
    member: Member,
    intentId: string,
    body: { readonly answer: ApprovalAnswer; readonly reason: string | null },
    session: SessionTimes,
  ): Promise<AnswerOutcome> => {
    if (!isApproverRole(member)) return { kind: "refused", why: "not_an_approver" };
    const reason = body.reason?.trim() ?? "";
    if (reason.length > DECLINE_REASON_MAX) return { kind: "bad_reason" };
    const id = IntentId(intentId);

    const before = await deps.store.inWorkspace(member.workspaceId, async (tx) => {
      const payment = await tx.held(id);
      const me = await tx.answerer(member.userId);
      if (payment === null || me === null) return { payment, refused: null };
      // Locking a price can't be undone, so someone the rules refuse never
      // gets that far. With no quote at all the size is unknown (no_price):
      // the relock below finds a price and the check after it has the last word.
      const check = checkAnswer({
        payment: atNewestQuote(payment),
        answerer: me,
        answer: body.answer,
        singleApproverMaxMinor: await tx.singleApproverMax(),
        signedInAt: session.signedInAt,
        now: deps.clock.now(),
      });
      return {
        payment,
        refused: check.kind === "refused" && check.why !== "no_price" ? check : null,
      };
    });
    const first = before.payment?.intent ?? null;
    if (first === null) return { kind: "not_found" };
    if (first.status !== "awaiting_approval") {
      return { kind: "not_awaiting_approval", status: first.status };
    }
    // A card payment locks a price that is good now before anyone says yes.
    if (body.answer === "approve" && first.rail === "card") {
      if (before.refused !== null) return before.refused;
      const relock = await deps.relock(member.workspaceId, id);
      if (relock.kind === "not_found") return { kind: "not_found" };
      if (relock.kind === "not_awaiting_approval") {
        return { kind: "not_awaiting_approval", status: relock.status };
      }
      if (relock.kind !== "locked" && relock.kind !== "already_locked") {
        return { kind: "price_changed", relock };
      }
    }

    try {
      return await deps.store.inWorkspace(member.workspaceId, async (tx) => {
        const agent = await tx.lockAgent(first.agentId);
        const payment = await tx.held(id);
        if (payment === null) return { kind: "not_found" } as const;
        const intent = payment.intent;
        if (intent.status !== "awaiting_approval" || intent.decision === null) {
          return { kind: "not_awaiting_approval", status: intent.status } as const;
        }
        const me = await tx.answerer(member.userId);
        if (me === null) return { kind: "refused", why: "not_an_approver" } as const;
        const now = deps.clock.now();
        const check = checkAnswer({
          payment,
          answerer: me,
          answer: body.answer,
          singleApproverMaxMinor: await tx.singleApproverMax(),
          signedInAt: session.signedInAt,
          now,
        });
        if (check.kind === "refused") return check;

        await tx.addAnswer({
          intentId: id,
          userId: member.userId,
          step: check.step,
          answer: body.answer,
          reason: reason === "" ? null : reason,
          // Proof of the sign-in. Without one in the token, the token's own
          // time is the best we know; rule 18 refused that case above ₦5m.
          signedInAt: instant(Math.min(session.signedInAt ?? session.issuedAt, now)),
        });

        if (body.answer === "decline") {
          const decision = { outcome: "block" as const, checks: intent.decision.checks };
          const message = reason === "" ? DEFAULT_DECLINE_MESSAGE : reason;
          if (!(await tx.reject(id, decision, member.userId, message))) {
            throw new Undo({ kind: "not_awaiting_approval", status: intent.status });
          }
          return {
            kind: "declined",
            intent: { ...intent, status: "rejected", decision },
            step: check.step,
          } as const;
        }
        if (!check.completes) return { kind: "awaiting_second", intent, step: check.step } as const;
        const out = await approveHeld(
          tx,
          agent,
          intent,
          member.userId,
          reason === "" ? null : reason,
          now,
        );
        if (out.kind !== "approved") {
          // not_an_approver can't happen here: the answerer was checked above.
          throw new Undo(
            out.kind === "not_an_approver" ? { kind: "refused", why: "not_an_approver" } : out,
          );
        }
        return { ...out, step: check.step };
      });
    } catch (error) {
      if (error instanceof Undo) return error.outcome;
      throw error;
    }
  };
}
