/**
 * The payments desk (ADR 0018, 4.5; D1 a): a person prepares a payment and it
 * goes through the same engine as an agent's, as the workspace's desk agent
 * (migration 0028). Owners and payers prepare; the database also lets an
 * approver, so this is the stricter of the two.
 *
 * What differs from an agent's payment:
 *   - the person is recorded as `prepared_by`, so they can't approve it
 *     themselves (rule 7);
 *   - a workspace pause doesn't hold it: a pause stops agents, not people
 *     (ADR 0018, 7, assumption 2). It still goes to a person by the ladder;
 *   - there is no key, so no key limits;
 *   - the idempotency key is the person's own: two people who pick the same
 *     key make two payments, not one.
 */
import type { Currency, Rail } from "@ase/domain";
import type { SubmitResult, submitSpendIntent } from "../intents/submit-spend-intent";
import type { Member } from "../member/ports";
import type { PaymentsStore } from "./ports";

/** What a desk payment says when the person leaves the task out. */
export const DESK_TASK = "A person prepared this payment on the payments desk.";

/** Room left for the person's own key inside the stored one (1 to 255 characters). */
export const DESK_KEY_MAX = 200;

export interface DeskPayment {
  readonly idempotencyKey: string;
  /** SHA-256 of the canonical request body, computed at the edge. */
  readonly requestHash: string;
  readonly rail: Rail;
  readonly amountMinor: bigint;
  readonly currency: Currency;
  readonly merchant: string | null;
  readonly payeeId: string | null;
  readonly task: string | null;
  readonly reason: string;
}

export type PreparePaymentOutcome =
  | { readonly kind: "forbidden" }
  /** Every workspace gets a desk when it is made (0028); this is a broken workspace. */
  | { readonly kind: "no_desk" }
  | Exclude<SubmitResult, { readonly kind: "key_limit" }>;

const prepares = (member: Member) => member.role === "owner" || member.role === "payer";

export interface PreparePaymentDeps {
  readonly payments: PaymentsStore;
  readonly submit: ReturnType<typeof submitSpendIntent>;
}

export function preparePayment(deps: PreparePaymentDeps) {
  return async (member: Member, payment: DeskPayment): Promise<PreparePaymentOutcome> => {
    if (!prepares(member)) return { kind: "forbidden" };
    if (payment.idempotencyKey.length > DESK_KEY_MAX) {
      throw new RangeError(`a desk idempotency key is at most ${DESK_KEY_MAX} characters`);
    }
    const desk = await deps.payments.inWorkspace(member.workspaceId, (tx) => tx.desk());
    if (desk === null) return { kind: "no_desk" };
    const result = await deps.submit({
      agent: { agentId: desk, workspaceId: member.workspaceId },
      idempotencyKey: `${member.userId}:${payment.idempotencyKey}`,
      requestHash: payment.requestHash,
      rail: payment.rail,
      amountMinor: payment.amountMinor,
      currency: payment.currency,
      merchant: payment.merchant,
      payeeId: payment.payeeId,
      task: payment.task ?? DESK_TASK,
      reason: payment.reason,
      preparedBy: member.userId,
    });
    // The desk has no key, so no key limit can apply.
    if (result.kind === "key_limit") throw new Error("a key limit on the payments desk");
    return result;
  };
}
