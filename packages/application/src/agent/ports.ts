/**
 * Ports for what an agent can see and do beyond asking (ADR 0012): its
 * budget, the payees it may pay, paying a merchant's checkout, and a
 * person approving a held intent.
 */
import type {
  AgentId,
  AgentState,
  Currency,
  Instant,
  IntentId,
  Mandate,
  Money,
  Payee,
  PayeeId,
  PeriodWindow,
} from "@ase/domain";
import type { StoredDecision, StoredIntent } from "../ports";
import type { CardDetails } from "../rails/ports";

/** Read-only, inside one workspace transaction. */
export interface AgentViewTransaction {
  /** The agent's rule set in `currency` (one per currency, unit 34). Never "the newest". */
  mandateInForce(agentId: AgentId, now: Instant, currency: Currency): Promise<Mandate | null>;
  /** Sums of this agent's intents in `currency` created inside `window`. */
  spendInWindow(
    agentId: AgentId,
    currency: Currency,
    window: PeriodWindow,
  ): Promise<{ readonly committed: Money; readonly awaitingApproval: Money }>;
  /** Every payee in the workspace. The use case decides what an agent may see. */
  payees(): Promise<readonly Payee[]>;
}

export interface AgentViewStore {
  inWorkspace<T>(
    workspaceId: Mandate["workspaceId"],
    fn: (tx: AgentViewTransaction) => Promise<T>,
  ): Promise<T>;
}

/** What a person approving a held intent reads and writes, in one transaction. */
export interface ApprovalTransaction {
  findIntentById(id: IntentId): Promise<StoredIntent | null>;
  lockAgent(agentId: AgentId): Promise<AgentState | null>;
  /** The rule set in the intent's currency (one per currency, unit 34). */
  mandateInForce(agentId: AgentId, now: Instant, currency: Currency): Promise<Mandate | null>;
  committedSpend(agentId: AgentId, currency: Currency, window: PeriodWindow): Promise<Money>;
  /** null if no such payee in this workspace. */
  findPayee(payeeId: PayeeId): Promise<Payee | null>;
  /** Whether this user is an owner or approver of the workspace. */
  isApprover(userId: string): Promise<boolean>;
  /**
   * awaiting_approval -> approved, with a human decision by `userId`. False,
   * and nothing written, if the intent is no longer awaiting approval.
   */
  approve(
    intentId: IntentId,
    decision: StoredDecision,
    userId: string,
    note: string | null,
  ): Promise<boolean>;
}

export interface ApprovalStore {
  inWorkspace<T>(
    workspaceId: Mandate["workspaceId"],
    fn: (tx: ApprovalTransaction) => Promise<T>,
  ): Promise<T>;
}

export type CheckoutResult =
  | { readonly status: "paid"; readonly merchantRef: string }
  | { readonly status: "declined"; readonly reason: string }
  /** No answer we can trust: the card itself refuses a second charge. */
  | { readonly status: "unknown" };

/**
 * Merchants with a registered agent checkout. The list comes from our own
 * configuration, never from an agent, so card details only ever go to an
 * endpoint we chose (ADR 0012, 2.2).
 */
export interface MerchantCheckout {
  supports(merchant: string): boolean;
  pay(
    merchant: string,
    request: { readonly orderRef: string; readonly amount: Money; readonly card: CardDetails },
    deadlineMs: number,
  ): Promise<CheckoutResult>;
}

/** No merchant has a checkout: the default outside the demo. */
export const noMerchantCheckouts: MerchantCheckout = {
  supports: () => false,
  pay: () => Promise.resolve({ status: "declined", reason: "no_checkout" }),
};
