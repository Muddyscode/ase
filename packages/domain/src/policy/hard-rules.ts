/**
 * The hard-rule policy (ADR 0003, sections 2.3 to 2.5).
 *
 * One pure function. It reads nothing: the use case gathers the agent, the
 * mandate and the usage figures inside one locked transaction (Unit 5) and
 * passes them in. All eight checks run every time, in blueprint order, and
 * the outcome is the strictest of them.
 */
import { DomainError } from "../errors";
import { MAX_MERCHANT_LENGTH, merchantAllowed, normaliseMerchant } from "../mandate/merchant";
import {
  isPayeeUsable,
  isRail,
  PAYEE_KIND_FOR_RAIL,
  type Payee,
  type PayeeId,
  type Rail,
} from "../payee/payee";
import { RAIL_CURRENCY, savedPayeeAllowed } from "../payee/rules";
import { isMandateActive, type Mandate } from "../mandate/mandate";
import type { AgentId } from "../mandate/ids";
import { toDecimalString } from "../money/decimal";
import { Money } from "../money/money";
import { isInstant, type Instant } from "../time/instant";
import { isWithinWindow } from "../time/period";
import { strictest, type Outcome } from "./outcome";

export const HARD_RULES = [
  "agent_active",
  "mandate_active",
  "single_payment_cap",
  "period_budget",
  "payee_allowed",
  "velocity",
  "time_window",
  "approval_threshold",
] as const;
export type HardRule = (typeof HARD_RULES)[number];

export type CheckOutcome = "pass" | "review" | "block";

/** Stable codes for the API, the Decision row and the receipt. */
export type CheckCode =
  | "agent_paused"
  | "agent_mismatch"
  | "mandate_inactive"
  | "currency_not_in_mandate"
  | "over_single_cap"
  | "over_period_budget"
  | "rail_not_in_mandate"
  | "merchant_not_allowed"
  | "payee_not_allowed"
  | "payee_cooling_off"
  | "velocity_exceeded"
  | "outside_time_window"
  | "over_approval_threshold"
  /** Above what was approved for a repeating payment, but within what an owner may allow (unit 68). */
  | "over_approved_amount"
  /** A limit an owner approved this one payment past (unit 61). The check passes. */
  | "passed_by_owner";

export type CheckDetails = Readonly<Record<string, string | number | boolean | null>>;

export interface CheckResult {
  readonly rule: HardRule;
  readonly outcome: CheckOutcome;
  /** null when the check passed. */
  readonly code: CheckCode | null;
  /** Plain English, safe to show the agent. */
  readonly message: string;
  readonly details: CheckDetails;
}

export interface HardRuleDecision {
  readonly outcome: Outcome;
  /** All eight checks, in HARD_RULES order, every time. */
  readonly checks: readonly CheckResult[];
}

/** A card payment names a merchant; transfers and bills name a saved payee (ADR 0004). */
export type SpendRequest =
  | {
      readonly agentId: AgentId;
      readonly amount: Money;
      readonly rail: "card";
      readonly merchant: string;
    }
  | {
      readonly agentId: AgentId;
      readonly amount: Money;
      readonly rail: "transfer" | "bill";
      readonly payeeId: PayeeId;
    };

export interface AgentState {
  readonly id: AgentId;
  readonly status: "active" | "paused";
}

export interface Usage {
  /** Held plus settled spend in the mandate's current period (ADR 0003, A8). */
  readonly periodSpent: Money;
  /** This agent's intents in the 60 minutes before now, blocked ones included (A4). */
  readonly requestsInLastHour: number;
}

export interface HardRuleInput {
  readonly request: SpendRequest;
  readonly agent: AgentState;
  /** The agent's latest mandate version, or null if it has none. */
  readonly mandate: Mandate | null;
  /**
   * For transfers and bills: the payee named by request.payeeId, read in the
   * same transaction, or null if no such payee exists. Always null for cards.
   */
  readonly payee: Payee | null;
  readonly usage: Usage;
  readonly now: Instant;
  /**
   * The most a person already approved for this exact payment: a repeating
   * payment's approved terms (rules 3 and 5 of the repeating payment rules).
   * It replaces the approval threshold: up to it the payment passes, above it
   * a person approves even below the threshold. Every other rule still
   * applies. Omitted or null: no standing approval.
   */
  readonly standingApproval?: Money | null;
  /**
   * The owner checked the bank's name for this payee and signed in again when
   * they set this repeating payment up (unit 68, rule 2), so it does not wait
   * out a new payee's cooling-off. Nothing else about the payee is loosened.
   */
  readonly payeeConfirmed?: boolean;
  /**
   * An owner's yes to this one repeating payment date past some limits
   * (unit 61). Each named limit that blocks with its own code passes instead,
   * and says so. Omitted or null: no limit is passed.
   */
  readonly ownerPass?: OwnerPass | null;
}

/**
 * Limits an owner can approve one repeating payment date past (unit 61, rule
 * 2; the approved amount since unit 68, rule 3), with the code each stops with. A payee that isn't allowed or is still
 * cooling off, a paused agent and a missing mandate are never passed.
 */
export const PASSABLE_LIMITS = {
  single_payment_cap: "over_single_cap",
  period_budget: "over_period_budget",
  velocity: "velocity_exceeded",
  time_window: "outside_time_window",
  approval_threshold: "over_approved_amount",
} as const satisfies Partial<Record<HardRule, CheckCode>>;
export type PassableLimit = keyof typeof PASSABLE_LIMITS;
export const PASSABLE_RULES = Object.keys(PASSABLE_LIMITS) as readonly PassableLimit[];

export const isPassableLimit = (rule: string): rule is PassableLimit => rule in PASSABLE_LIMITS;

/** An owner's yes to one payment past these limits, and who gave it. */
export interface OwnerPass {
  readonly rules: readonly PassableLimit[];
  readonly by: string;
}

/** The request itself is unusable: refused before any rule runs. */
export class InvalidSpendRequestError extends DomainError {
  readonly code = "invalid_amount";
}

/** The caller (a use case, not the agent) passed inconsistent inputs. A bug. */
export class InvalidPolicyInputError extends DomainError {
  readonly code = "invalid_policy_input";
}

const PERIOD_LABEL = { day: "daily", week: "weekly", month: "monthly" } as const;

const RAIL_NAME: Record<Rail, string> = { card: "Card", transfer: "Transfer", bill: "Bill" };

const money = (m: Money): string => `${toDecimalString(m)} ${m.currency}`;

const pass = (rule: HardRule, message: string, details: CheckDetails = {}): CheckResult =>
  Object.freeze({ rule, outcome: "pass", code: null, message, details: Object.freeze(details) });

const fail = (
  rule: HardRule,
  outcome: "review" | "block",
  code: CheckCode,
  message: string,
  details: CheckDetails = {},
): CheckResult => Object.freeze({ rule, outcome, code, message, details: Object.freeze(details) });

function validateInput(input: HardRuleInput): void {
  const { request, usage, mandate, now } = input;
  if (!(request.amount instanceof Money) || !request.amount.isPositive()) {
    throw new InvalidSpendRequestError("A spend request must be a positive amount");
  }
  const rail: unknown = request.rail;
  if (!isRail(rail)) {
    throw new InvalidSpendRequestError("A spend request needs a rail: card, transfer or bill");
  }
  if (request.rail === "card") {
    if (typeof request.merchant !== "string") {
      throw new InvalidSpendRequestError("A card payment needs a merchant");
    }
    if (input.payee !== null) {
      throw new InvalidPolicyInputError("A card payment has no saved payee");
    }
  } else {
    if (typeof request.payeeId !== "string" || request.payeeId.trim() === "") {
      throw new InvalidSpendRequestError("A transfer or bill needs a payee id");
    }
    if (input.payee !== null && input.payee.id !== request.payeeId) {
      throw new InvalidPolicyInputError("The payee passed in is not the one requested");
    }
  }
  if (!isInstant(now)) {
    throw new InvalidPolicyInputError("now must be an instant");
  }
  if (!Number.isSafeInteger(usage.requestsInLastHour) || usage.requestsInLastHour < 0) {
    throw new InvalidPolicyInputError("requestsInLastHour must be a whole number, at least 0");
  }
  if (!(usage.periodSpent instanceof Money) || usage.periodSpent.isNegative()) {
    throw new InvalidPolicyInputError("periodSpent must be Money, at least zero");
  }
  if (mandate !== null && usage.periodSpent.currency !== mandate.currency) {
    throw new InvalidPolicyInputError(
      `periodSpent is in ${usage.periodSpent.currency}, the mandate in ${mandate.currency}`,
    );
  }
}

function checkAgent({ request, agent }: HardRuleInput): CheckResult {
  if (request.agentId !== agent.id) {
    return fail("agent_active", "block", "agent_mismatch", "The request is not from this agent.");
  }
  if (agent.status !== "active") {
    return fail("agent_active", "block", "agent_paused", "This agent is paused.");
  }
  return pass("agent_active", "Agent is active.");
}

/** The mandate rules 3 to 8 can use, or null when rule 2 failed. */
function usableMandate({ mandate, agent, now }: HardRuleInput): Mandate | null {
  if (mandate === null || mandate.agentId !== agent.id || !isMandateActive(mandate, now)) {
    return null;
  }
  return mandate;
}

function checkMandate(input: HardRuleInput, m: Mandate | null): CheckResult {
  if (m === null) {
    return fail(
      "mandate_active",
      "block",
      "mandate_inactive",
      "This agent has no active mandate.",
      {
        mandateVersion: input.mandate?.version ?? null,
      },
    );
  }
  return pass("mandate_active", "Mandate is active.", { mandateVersion: m.version });
}

const noMandate = (rule: HardRule): CheckResult =>
  fail(rule, "block", "mandate_inactive", "Cannot check without an active mandate.");

const wrongCurrency = (rule: HardRule, m: Mandate, amount: Money): CheckResult =>
  fail(
    rule,
    "block",
    "currency_not_in_mandate",
    `The mandate is in ${m.currency}; this request is in ${amount.currency}.`,
    {
      mandateCurrency: m.currency,
      requestCurrency: amount.currency,
    },
  );

function checkSingleCap({ request }: HardRuleInput, m: Mandate): CheckResult {
  const railCurrency = RAIL_CURRENCY[request.rail];
  if (request.amount.currency !== railCurrency) {
    return fail(
      "single_payment_cap",
      "block",
      "currency_not_in_mandate",
      `${RAIL_NAME[request.rail]} payments are in ${railCurrency}; this request is in ${request.amount.currency}.`,
      { rail: request.rail, requestCurrency: request.amount.currency },
    );
  }
  if (request.amount.currency !== m.currency)
    return wrongCurrency("single_payment_cap", m, request.amount);
  const details = { amount: money(request.amount), cap: money(m.singlePaymentCap) };
  if (request.amount.greaterThan(m.singlePaymentCap)) {
    return fail(
      "single_payment_cap",
      "block",
      "over_single_cap",
      "The amount is above the single-payment cap.",
      details,
    );
  }
  return pass("single_payment_cap", "Within the single-payment cap.", details);
}

function checkBudget({ request, usage }: HardRuleInput, m: Mandate): CheckResult {
  if (request.amount.currency !== m.currency)
    return wrongCurrency("period_budget", m, request.amount);
  // Compared as raw bigints: an absurd amount from an agent must produce a
  // block, not an out-of-range error from building the sum as Money.
  const after = usage.periodSpent.minor + request.amount.minor;
  const details = {
    period: m.period,
    spent: money(usage.periodSpent),
    amount: money(request.amount),
    budget: money(m.periodBudget),
  };
  if (after > m.periodBudget.minor) {
    return fail(
      "period_budget",
      "block",
      "over_period_budget",
      `This would exceed the ${PERIOD_LABEL[m.period]} budget.`,
      details,
    );
  }
  return pass("period_budget", "Within the period budget.", details);
}

function checkPayee(input: HardRuleInput, m: Mandate): CheckResult {
  const { request } = input;
  if (request.rail === "card") {
    const rule = m.payees.card;
    if (rule === undefined) {
      return fail(
        "payee_allowed",
        "block",
        "rail_not_in_mandate",
        "This mandate does not allow card payments.",
        { rail: "card" },
      );
    }
    // The merchant string comes from the agent: bound what gets recorded.
    const details = {
      rail: "card",
      merchant: normaliseMerchant(request.merchant).slice(0, MAX_MERCHANT_LENGTH),
      mode: rule.mode,
    };
    if (!merchantAllowed(rule, request.merchant)) {
      return fail(
        "payee_allowed",
        "block",
        "merchant_not_allowed",
        "This merchant is not allowed by the mandate.",
        details,
      );
    }
    return pass("payee_allowed", "Merchant is allowed.", details);
  }

  const rule = m.payees[request.rail];
  if (rule === undefined) {
    return fail(
      "payee_allowed",
      "block",
      "rail_not_in_mandate",
      `This mandate does not allow ${request.rail} payments.`,
      { rail: request.rail },
    );
  }
  const p = input.payee;
  // The id comes from the agent: bound what gets recorded.
  const details = { rail: request.rail, payeeId: request.payeeId.slice(0, 64) };
  if (
    p === null ||
    p.workspaceId !== m.workspaceId ||
    p.kind !== PAYEE_KIND_FOR_RAIL[request.rail] ||
    p.status === "disabled" ||
    !savedPayeeAllowed(rule, p)
  ) {
    return fail(
      "payee_allowed",
      "block",
      "payee_not_allowed",
      "This payee is not allowed by the mandate.",
      details,
    );
  }
  if (!isPayeeUsable(p, input.now)) {
    if (input.payeeConfirmed === true) {
      return pass(
        "payee_allowed",
        "Payee is allowed. The owner confirmed the bank's name for it at set-up, so it doesn't wait.",
        { ...details, label: p.label, confirmed_at_setup: true },
      );
    }
    return fail(
      "payee_allowed",
      "block",
      "payee_cooling_off",
      "This payee was added recently and is still cooling off.",
      { ...details, activeFrom: p.activeFrom },
    );
  }
  return pass("payee_allowed", "Payee is allowed.", { ...details, label: p.label });
}

function checkVelocity({ usage }: HardRuleInput, m: Mandate): CheckResult {
  const details = {
    requestsInLastHour: usage.requestsInLastHour,
    maxRequestsPerHour: m.maxRequestsPerHour,
  };
  if (usage.requestsInLastHour >= m.maxRequestsPerHour) {
    return fail(
      "velocity",
      "block",
      "velocity_exceeded",
      "Too many requests in the last hour.",
      details,
    );
  }
  return pass("velocity", "Within the hourly request limit.", details);
}

function checkTimeWindow({ now }: HardRuleInput, m: Mandate): CheckResult {
  if (m.timeWindow === null) return pass("time_window", "No time window set.");
  const details = {
    days: m.timeWindow.days.join(","),
    startMinute: m.timeWindow.startMinute,
    endMinute: m.timeWindow.endMinute,
  };
  if (!isWithinWindow(m.timeWindow, now)) {
    return fail(
      "time_window",
      "block",
      "outside_time_window",
      "Outside the mandate's allowed hours (Lagos time).",
      details,
    );
  }
  return pass("time_window", "Inside the allowed hours.", details);
}

function checkThreshold({ request, standingApproval }: HardRuleInput, m: Mandate): CheckResult {
  if (request.amount.currency !== m.currency)
    return wrongCurrency("approval_threshold", m, request.amount);
  const details = { amount: money(request.amount), threshold: money(m.approvalThreshold) };
  const standing = standingApproval ?? null;
  // A repeating payment: what a person approved replaces the threshold, both
  // ways. Up to it, no one is asked again (rule 3); above it, a person is,
  // even below the threshold (rule 5). Up to the threshold that person can be
  // the owner, who allows the one date (unit 68, rule 3); above it, someone
  // else approves, as for any payment that size.
  if (standing !== null && standing.currency === request.amount.currency) {
    const withStanding = { ...details, standing_approval: money(standing) };
    if (request.amount.greaterThan(standing)) {
      if (!request.amount.greaterThan(m.approvalThreshold)) {
        return fail(
          "approval_threshold",
          "review",
          "over_approved_amount",
          "Above the amount approved for this repeating payment.",
          withStanding,
        );
      }
      return fail(
        "approval_threshold",
        "review",
        "over_approval_threshold",
        "Above the amount approved for this repeating payment; a person must approve.",
        withStanding,
      );
    }
    return pass(
      "approval_threshold",
      "Within the amount a person approved for this repeating payment.",
      withStanding,
    );
  }
  if (request.amount.greaterThan(m.approvalThreshold)) {
    return fail(
      "approval_threshold",
      "review",
      "over_approval_threshold",
      "Above the approval threshold; a person must approve.",
      details,
    );
  }
  return pass("approval_threshold", "Within the approval threshold.", details);
}

const toOutcome = (c: CheckOutcome): Outcome => (c === "pass" ? "approve" : c);

/**
 * Run all eight hard rules. Throws only for an unusable request
 * (InvalidSpendRequestError) or inconsistent caller input
 * (InvalidPolicyInputError); every rule failure is a result, not an error.
 */
/** A limit the owner approved past becomes a pass that names it (unit 61, rule 7). */
function applyOwnerPass(c: CheckResult, pass: OwnerPass | null | undefined): CheckResult {
  if (pass === null || pass === undefined || c.outcome === "pass") return c;
  if (!isPassableLimit(c.rule) || !pass.rules.includes(c.rule)) return c;
  if (c.code !== PASSABLE_LIMITS[c.rule]) return c;
  return Object.freeze({
    rule: c.rule,
    outcome: "pass",
    code: "passed_by_owner",
    message: `${c.message} An owner approved this one payment past it.`,
    details: Object.freeze({ ...c.details, passed: c.code, passed_by: pass.by }),
  });
}

/**
 * The limits stopping a decision, split: those an owner can approve one date
 * past, and whether anything else stops it too (unit 61, rules 2 and 3).
 */
export function limitsStopping(
  checks: readonly {
    readonly rule: string;
    readonly outcome: string;
    readonly code: string | null;
  }[],
): {
  readonly passable: readonly PassableLimit[];
  readonly other: boolean;
} {
  const passable: PassableLimit[] = [];
  let other = false;
  for (const c of checks) {
    if (c.outcome === "pass") continue;
    if (isPassableLimit(c.rule) && c.code === PASSABLE_LIMITS[c.rule]) passable.push(c.rule);
    // Any other review is a question for an approver, not a stop.
    else if (c.outcome === "block") other = true;
  }
  return { passable, other };
}

export function evaluateHardRules(input: HardRuleInput): HardRuleDecision {
  validateInput(input);
  const m = usableMandate(input);
  const checks: CheckResult[] = [checkAgent(input), checkMandate(input, m)];
  if (m === null) {
    checks.push(...HARD_RULES.slice(2).map(noMandate));
  } else {
    checks.push(
      checkSingleCap(input, m),
      checkBudget(input, m),
      checkPayee(input, m),
      checkVelocity(input, m),
      checkTimeWindow(input, m),
      checkThreshold(input, m),
    );
  }
  const judged = checks.map((c) => applyOwnerPass(c, input.ownerPass));
  return Object.freeze({
    outcome: strictest(...judged.map((c) => toOutcome(c.outcome))),
    checks: Object.freeze(judged),
  });
}
