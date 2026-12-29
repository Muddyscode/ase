/**
 * What an agent can see and do beyond asking (ADR 0012), and the one thing
 * a person does for it before the dashboard exists: approve a held intent.
 *
 *   getBudget        the mandate's period, budget and what is used, read now
 *   listAgentPayees  only payees the mandate allows, last 4 only (Q5 a)
 *   getIntentCard    the card on an agent's own intent: last 4, never more
 *   payCheckout      Àṣẹ posts the card to the merchant's registered checkout (Q1 b)
 *   approveIntent    a person approves; budget checked again (Q7 a)
 */
import {
  IntentId,
  Money,
  isMandateActive,
  isPayeeUsable,
  maskAccountNumber,
  periodWindow,
  savedPayeeAllowed,
  type AgentState,
  type Currency,
  type Instant,
  type Mandate,
  type Payee,
  type PayeeKind,
  type Period,
  type WorkspaceId,
} from "@ase/domain";
import type { AuthenticatedAgent } from "../intents/authenticate-agent";
import type { Clock, IntentStore, StoredIntent } from "../ports";
import type { ExecutionStore, Rails, StoredCard } from "../rails/ports";
import type { RelockResult } from "../fx/relock-fx-quote";
import type { AgentViewStore, ApprovalStore, ApprovalTransaction, MerchantCheckout } from "./ports";

// --- Budget -------------------------------------------------------------------

export interface BudgetView {
  readonly mandateVersion: number;
  readonly currency: Currency;
  readonly period: Period;
  readonly window: { readonly start: Instant; readonly end: Instant };
  readonly budget: Money;
  /** Approved, paying or paid: what counts against the budget. */
  readonly committed: Money;
  /** Waiting for a person; counts only once approved. */
  readonly awaitingApproval: Money;
  /** budget - committed, never below zero. */
  readonly remaining: Money;
  readonly singlePaymentCap: Money;
  readonly approvalThreshold: Money;
  readonly active: boolean;
}

export type BudgetOutcome =
  | { readonly kind: "budget"; readonly view: BudgetView }
  | { readonly kind: "none" }
  /** The agent has a rule set in each currency and the caller named none. */
  | { readonly kind: "currency_required"; readonly currencies: readonly Currency[] };

const CURRENCIES: readonly Currency[] = ["NGN", "USD"];

/**
 * Read at the moment of the request, never cached (blueprint section 5).
 * One rule set per currency (unit 34): with `currency`, that rule set. Without
 * it, the agent's only rule set; an agent with two must say which, rather
 * than be shown the limits of the other currency.
 */
export function getBudget(store: AgentViewStore, clock: Clock) {
  return (agent: AuthenticatedAgent, currency?: Currency): Promise<BudgetOutcome> =>
    store.inWorkspace(agent.workspaceId, async (tx) => {
      const now = clock.now();
      let mandate: Mandate | null;
      if (currency !== undefined) {
        mandate = await tx.mandateInForce(agent.agentId, now, currency);
      } else {
        const found: Mandate[] = [];
        for (const c of CURRENCIES) {
          const m = await tx.mandateInForce(agent.agentId, now, c);
          if (m !== null) found.push(m);
        }
        if (found.length > 1) {
          return { kind: "currency_required", currencies: found.map((m) => m.currency) } as const;
        }
        mandate = found[0] ?? null;
      }
      if (mandate === null) return { kind: "none" } as const;
      const window = periodWindow(mandate.period, now);
      const spend = await tx.spendInWindow(agent.agentId, mandate.currency, window);
      const left = mandate.periodBudget.minus(spend.committed);
      return {
        kind: "budget",
        view: {
          mandateVersion: mandate.version,
          currency: mandate.currency,
          period: mandate.period,
          window,
          budget: mandate.periodBudget,
          committed: spend.committed,
          awaitingApproval: spend.awaitingApproval,
          remaining: left.isNegative() ? Money.zero(mandate.currency) : left,
          singlePaymentCap: mandate.singlePaymentCap,
          approvalThreshold: mandate.approvalThreshold,
          active: isMandateActive(mandate, now),
        },
      } as const;
    });
}

// --- Payees -------------------------------------------------------------------

export interface AgentPayee {
  readonly id: string;
  readonly kind: PayeeKind;
  /** The rail that pays it. */
  readonly rail: "transfer" | "bill";
  readonly label: string;
  readonly tags: readonly string[];
  /** Bank code, or biller id. */
  readonly institution: string;
  /** Last 4 of the account number or customer reference. Never more. */
  readonly last4: string;
  /** False while cooling off (or disabled): a payment now would be blocked. */
  readonly usableNow: boolean;
  readonly activeFrom: Instant;
}

const last4 = (p: Payee): string =>
  maskAccountNumber(p.kind === "bank_account" ? p.accountNumber : p.customerRef).slice(-4);

/**
 * Only payees the mandate allows, never a disabled one (ADR 0012, Q5 a).
 * Saved payees are paid by transfer or bill, which only a naira rule set
 * can allow (migration 0004), so the naira rule set decides.
 */
export function listAgentPayees(store: AgentViewStore, clock: Clock) {
  return (agent: AuthenticatedAgent): Promise<readonly AgentPayee[]> =>
    store.inWorkspace(agent.workspaceId, async (tx) => {
      const now = clock.now();
      const mandate = await tx.mandateInForce(agent.agentId, now, "NGN");
      if (mandate === null) return [];
      const out: AgentPayee[] = [];
      for (const p of await tx.payees()) {
        if (p.status === "disabled") continue;
        const rail = p.kind === "bank_account" ? "transfer" : "bill";
        const rule = mandate.payees[rail];
        if (rule === undefined || !savedPayeeAllowed(rule, p)) continue;
        out.push({
          id: p.id,
          kind: p.kind,
          rail,
          label: p.label,
          tags: p.tags,
          institution: p.kind === "bank_account" ? p.bankCode : p.billerId,
          last4: last4(p),
          usableNow: isPayeeUsable(p, now),
          activeFrom: p.activeFrom,
        });
      }
      return out.sort((a, b) => (a.label < b.label ? -1 : a.label > b.label ? 1 : 0));
    });
}

// --- The card on an intent ----------------------------------------------------

export interface CardView {
  readonly last4: string;
  readonly merchant: string;
  readonly limitMinor: bigint;
  readonly status: StoredCard["status"];
  readonly expiresAt: Instant;
}

/** The newest card on one of this agent's intents; the caller has checked ownership. */
export function getIntentCard(store: ExecutionStore) {
  return async (agent: AuthenticatedAgent, intentId: string): Promise<CardView | null> => {
    const cards = await store.inWorkspace(agent.workspaceId, (tx) =>
      tx.cardsFor(IntentId(intentId)),
    );
    const c = cards[0];
    return c === undefined
      ? null
      : {
          last4: c.last4,
          merchant: c.merchant,
          limitMinor: c.limitMinor,
          status: c.status,
          expiresAt: c.expiresAt,
        };
  };
}

// --- Paying a merchant's checkout ---------------------------------------------

/** How long the merchant's checkout has to answer, including its own call to the issuer. */
export const CHECKOUT_DEADLINE_MS = 10_000;
export const REVEAL_DEADLINE_MS = 3_000;

export type CheckoutOutcome =
  | { readonly kind: "not_found" }
  | { readonly kind: "not_card" }
  /** Not (yet) holding a usable card: still deciding, held, blocked, or over. */
  | { readonly kind: "not_payable"; readonly status: StoredIntent["status"] }
  | { readonly kind: "no_checkout"; readonly merchant: string }
  /** A charge on this card was already approved: nothing is posted again. */
  | { readonly kind: "already_paid" }
  /** Another checkout for this intent is running in this process right now. */
  | { readonly kind: "in_progress" }
  | { readonly kind: "paid"; readonly merchantRef: string }
  | { readonly kind: "declined"; readonly reason: string }
  | { readonly kind: "unknown" };

export interface CheckoutDeps {
  readonly intents: IntentStore;
  readonly execution: ExecutionStore;
  readonly rails: Rails;
  readonly merchants: MerchantCheckout;
}

/**
 * Asks the issuer for the card details and posts them, once, to the
 * checkout registered for the intent's merchant (ADR 0012, 2.2). The agent
 * never sees them and never chooses where they go. A second call after an
 * approved charge posts nothing; and the single-use card would decline a
 * second charge anyway (ADR 0012, 2.4).
 */
export function payCheckout(deps: CheckoutDeps) {
  const running = new Set<string>();
  return async (
    agent: AuthenticatedAgent,
    intentId: string,
    orderRef: string,
  ): Promise<CheckoutOutcome> => {
    const id = IntentId(intentId);
    const intent = await deps.intents.inWorkspace(agent.workspaceId, (tx) =>
      tx.findIntent(agent.agentId, id),
    );
    if (intent === null) return { kind: "not_found" };
    if (intent.rail !== "card" || intent.merchant === null) return { kind: "not_card" };
    const merchant = intent.merchant;

    const card = await deps.execution.inWorkspace(agent.workspaceId, async (tx) => {
      const live = await tx.liveCard(id);
      return { live, approved: live === null ? 0 : await tx.approvedCharges(live.id) };
    });
    if (card.approved > 0 || intent.status === "settled") return { kind: "already_paid" };
    if (intent.status !== "card_issued" || card.live === null) {
      return { kind: "not_payable", status: intent.status };
    }
    const live = card.live;
    const issuer = deps.rails.issuers.find((i) => i.id === live.issuerId);
    if (!deps.merchants.supports(merchant) || issuer?.revealCard === undefined) {
      return { kind: "no_checkout", merchant };
    }

    if (running.has(id)) return { kind: "in_progress" };
    running.add(id);
    try {
      // Read again under the guard: a call that finished between the first read and
      // here has already been paid, and must not be paid twice.
      const again = await deps.execution.inWorkspace(agent.workspaceId, (tx) =>
        tx.approvedCharges(live.id),
      );
      if (again > 0) return { kind: "already_paid" };
      const details = await issuer.revealCard(live.cardRef, REVEAL_DEADLINE_MS);
      if (details === null) return { kind: "not_payable", status: intent.status };
      const result = await deps.merchants.pay(
        merchant,
        { orderRef, amount: intent.amount, card: details },
        CHECKOUT_DEADLINE_MS,
      );
      switch (result.status) {
        case "paid":
          return { kind: "paid", merchantRef: result.merchantRef };
        case "declined":
          return { kind: "declined", reason: result.reason };
        case "unknown":
          return { kind: "unknown" };
      }
    } finally {
      running.delete(id);
    }
  };
}

// --- A person approves a held intent ------------------------------------------

export type ApproveOutcome =
  | { readonly kind: "not_found" }
  | { readonly kind: "not_awaiting_approval"; readonly status: StoredIntent["status"] }
  | { readonly kind: "not_an_approver" }
  | { readonly kind: "no_mandate" }
  /** The owner changed the mandate after the hold; the intent must be asked again. */
  | { readonly kind: "mandate_changed" }
  /** Paused since the hold; its owner resumes it first. */
  | { readonly kind: "agent_paused" }
  /** Its payee was disabled, or its bank details replaced, since the hold. */
  | { readonly kind: "payee_unavailable" }
  /** Approving would take the period over budget: nothing changed. */
  | { readonly kind: "over_budget"; readonly remaining: Money }
  /** Card intents: the price moved or no rate; the person decides again (ADR 0008, 2.7). */
  | { readonly kind: "price_changed"; readonly relock: RelockResult }
  | { readonly kind: "approved"; readonly intent: StoredIntent };

export interface ApproveDeps {
  readonly store: ApprovalStore;
  readonly clock: Clock;
  /** RelockFxQuote, for card intents (ADR 0008, 2.7). */
  readonly relock: (workspaceId: WorkspaceId, intentId: IntentId) => Promise<RelockResult>;
}

/**
 * A member approves an intent that went to review (ADR 0012, Q7 a). The
 * dashboard (Unit 12) will call the same use case.
 *
 *  1. Card intents first lock a price that is good now (RelockFxQuote). If
 *     the rate moved beyond tolerance, nothing is approved.
 *  2. Then, under the agent's lock: still awaiting approval, the approver is
 *     a member, the mandate is active, and approving keeps the period
 *     within budget (awaiting_approval never counted, ADR 0006 A7).
 *  3. A human decision is written and the intent moves to `approved`; the
 *     outbox trigger queues its execution in the same transaction.
 */
export function approveIntent(deps: ApproveDeps) {
  return async (
    workspaceId: WorkspaceId,
    intentId: string,
    userId: string,
    note: string | null,
  ): Promise<ApproveOutcome> => {
    const id = IntentId(intentId);
    const read = await deps.store.inWorkspace(workspaceId, async (tx) => ({
      approver: await tx.isApprover(userId),
      intent: await tx.findIntentById(id),
    }));
    // Checked before the relock, so someone who cannot approve changes nothing.
    if (!read.approver) return { kind: "not_an_approver" };
    const first = read.intent;
    if (first === null) return { kind: "not_found" };
    if (first.status !== "awaiting_approval") {
      return { kind: "not_awaiting_approval", status: first.status };
    }

    if (first.rail === "card") {
      const relock = await deps.relock(workspaceId, id);
      if (relock.kind === "not_found") return { kind: "not_found" };
      if (relock.kind === "not_awaiting_approval") {
        return { kind: "not_awaiting_approval", status: relock.status };
      }
      if (relock.kind !== "locked" && relock.kind !== "already_locked") {
        return { kind: "price_changed", relock };
      }
    }

    return deps.store.inWorkspace(workspaceId, async (tx): Promise<ApproveOutcome> => {
      if (!(await tx.isApprover(userId))) return { kind: "not_an_approver" };
      const agent = await tx.lockAgent(first.agentId);
      const intent = await tx.findIntentById(id);
      if (intent === null) return { kind: "not_found" };
      return approveHeld(tx, agent, intent, userId, note, deps.clock.now());
    });
  };
}

/**
 * The last yes on a held intent, inside a transaction that holds the
 * agent's lock: the agent is not paused, the payee is still in use, the
 * mandate is the one the intent was judged against and still active, and
 * approving keeps the period within budget. Then a human
 * decision is written and the intent moves to `approved`; the outbox
 * trigger queues its execution in the same transaction.
 */
export async function approveHeld(
  tx: ApprovalTransaction,
  agent: AgentState | null,
  intent: StoredIntent,
  userId: string,
  note: string | null,
  now: Instant,
): Promise<ApproveOutcome> {
  if (intent.status !== "awaiting_approval" || intent.decision === null) {
    return { kind: "not_awaiting_approval", status: intent.status };
  }
  // The rules checked both when it was held; that can be days ago. A person
  // must not send money to an account the owner has since replaced.
  if (agent?.status !== "active") return { kind: "agent_paused" };
  if (intent.payeeId !== null) {
    const payee = await tx.findPayee(intent.payeeId);
    if (payee === null || payee.status === "disabled") return { kind: "payee_unavailable" };
  }
  const mandate = await tx.mandateInForce(intent.agentId, now, intent.amount.currency);
  if (mandate === null || !isMandateActive(mandate, now)) return { kind: "no_mandate" };
  // The rules judged the intent against one mandate version. A person approves that
  // judgement, not whatever the mandate says now (each version is its own row).
  if (mandate.id !== intent.mandateId) return { kind: "mandate_changed" };
  // The period the intent counts in is the one it was created in.
  const window = periodWindow(mandate.period, intent.createdAt);
  const committed = await tx.committedSpend(intent.agentId, mandate.currency, window);
  const remaining = mandate.periodBudget.minus(committed);
  if (intent.amount.currency !== mandate.currency || intent.amount.greaterThan(remaining)) {
    return {
      kind: "over_budget",
      remaining: remaining.isNegative() ? Money.zero(mandate.currency) : remaining,
    };
  }
  const decision = { outcome: "approve" as const, checks: intent.decision.checks };
  const moved = await tx.approve(intent.id, decision, userId, note);
  if (!moved) return { kind: "not_awaiting_approval", status: intent.status };
  return { kind: "approved", intent: { ...intent, status: "approved", decision } };
}
