/**
 * The Mandate: the authority an owner gives an agent (ADR 0003, section 2.2).
 *
 * Immutable and versioned. Editing never changes a mandate; it creates the
 * next version. Every field is validated at runtime as well as by the type
 * checker, because from Unit 4 mandates arrive from database rows.
 */
import { DomainError } from "../errors";
import type { WorkspaceId } from "../ledger/ids";
import { isCurrency, type Currency } from "../money/currency";
import { Money } from "../money/money";
import { isInstant, type Instant } from "../time/instant";
import {
  InvalidTimeWindowError,
  isPeriod,
  timeWindow,
  type Period,
  type TimeWindow,
} from "../time/period";
import type { AgentId, MandateId } from "./ids";
import {
  MAX_MERCHANT_LENGTH,
  MAX_MERCHANTS,
  normaliseMerchant,
  type MerchantRule,
} from "./merchant";

export const MAX_PURPOSE_LENGTH = 500;
export const MAX_REQUESTS_PER_HOUR = 10_000;

export interface Mandate {
  readonly id: MandateId;
  readonly workspaceId: WorkspaceId;
  readonly agentId: AgentId;
  /** 1, 2, 3 ... Each edit creates the next version. */
  readonly version: number;
  /** What the agent's spending is for, in words. Checked by the LLM in Unit 6. */
  readonly purpose: string;
  /** One currency per mandate (ADR 0003, A1). */
  readonly currency: Currency;
  readonly period: Period;
  readonly periodBudget: Money;
  readonly singlePaymentCap: Money;
  /** Above this, a payment needs a human (review). */
  readonly approvalThreshold: Money;
  readonly merchants: MerchantRule;
  /** Required, 1 to 10,000 (ADR 0003, A11). */
  readonly maxRequestsPerHour: number;
  /** null means any time. */
  readonly timeWindow: TimeWindow | null;
  readonly activeFrom: Instant;
  readonly revokedAt: Instant | null;
}

/** Fields an owner may change in a new version. */
export type MandateChanges = Partial<
  Pick<
    Mandate,
    | "purpose"
    | "currency"
    | "period"
    | "periodBudget"
    | "singlePaymentCap"
    | "approvalThreshold"
    | "merchants"
    | "maxRequestsPerHour"
    | "timeWindow"
  >
>;

export class InvalidMandateError extends DomainError {
  readonly code = "invalid_mandate";

  constructor(
    readonly field: string,
    reason: string,
  ) {
    super(`Invalid mandate ${field}: ${reason}`);
  }
}

function fail(field: string, reason: string): never {
  throw new InvalidMandateError(field, reason);
}

function requireId(field: string, value: unknown): void {
  if (typeof value !== "string" || value.trim() === "") {
    fail(field, "must be a non-empty string");
  }
}

function requireMoney(field: string, value: unknown, currency: Currency): Money {
  if (!(value instanceof Money)) {
    fail(field, "must be Money");
  }
  if (value.currency !== currency) {
    fail(field, `must be in the mandate currency ${currency}, got ${value.currency}`);
  }
  return value;
}

function validMerchants(value: unknown): MerchantRule {
  if (typeof value !== "object" || value === null) {
    fail("merchants", "must be an allow or deny rule");
  }
  const { mode, merchants } = value as { mode?: unknown; merchants?: unknown };
  if (mode !== "allow" && mode !== "deny") {
    fail("merchants", 'mode must be "allow" or "deny"');
  }
  if (!Array.isArray(merchants)) {
    fail("merchants", "merchants must be a list");
  }
  const list: unknown[] = merchants;
  if (list.length > MAX_MERCHANTS) {
    fail("merchants", `at most ${MAX_MERCHANTS} merchants`);
  }
  const normalised: string[] = [];
  for (const m of list) {
    if (typeof m !== "string") {
      fail("merchants", "every merchant must be a string");
    }
    const n = normaliseMerchant(m);
    if (n === "" || n.length > MAX_MERCHANT_LENGTH) {
      fail("merchants", `merchant ${JSON.stringify(m)} is empty or too long`);
    }
    if (!normalised.includes(n)) normalised.push(n);
  }
  if (mode === "allow" && normalised.length === 0) {
    fail("merchants", "an allow list needs at least one merchant");
  }
  return Object.freeze({ mode, merchants: Object.freeze(normalised) });
}

/** Validate every field and return a frozen Mandate. Throws InvalidMandateError. */
export function createMandate(input: Mandate): Mandate {
  requireId("id", input.id);
  requireId("workspaceId", input.workspaceId);
  requireId("agentId", input.agentId);
  if (!Number.isSafeInteger(input.version) || input.version < 1) {
    fail("version", "must be a whole number, at least 1");
  }

  const purpose: unknown = input.purpose;
  if (typeof purpose !== "string") fail("purpose", "must be text");
  const trimmed = purpose.trim();
  if (trimmed === "" || trimmed.length > MAX_PURPOSE_LENGTH) {
    fail("purpose", `must be 1 to ${MAX_PURPOSE_LENGTH} characters`);
  }

  const currency: unknown = input.currency;
  if (!isCurrency(currency)) fail("currency", `unsupported currency ${String(currency)}`);
  if (!isPeriod(input.period)) fail("period", 'must be "day", "week" or "month"');

  const periodBudget = requireMoney("periodBudget", input.periodBudget, currency);
  const singlePaymentCap = requireMoney("singlePaymentCap", input.singlePaymentCap, currency);
  const approvalThreshold = requireMoney("approvalThreshold", input.approvalThreshold, currency);
  if (!periodBudget.isPositive()) fail("periodBudget", "must be more than zero");
  if (!singlePaymentCap.isPositive()) fail("singlePaymentCap", "must be more than zero");
  if (singlePaymentCap.greaterThan(periodBudget)) {
    fail("singlePaymentCap", "cannot be more than the period budget");
  }
  if (approvalThreshold.isNegative()) fail("approvalThreshold", "cannot be negative");
  if (approvalThreshold.greaterThan(singlePaymentCap)) {
    fail("approvalThreshold", "cannot be more than the single-payment cap");
  }

  const merchants = validMerchants(input.merchants);

  const max = input.maxRequestsPerHour;
  if (!Number.isSafeInteger(max) || max < 1 || max > MAX_REQUESTS_PER_HOUR) {
    fail("maxRequestsPerHour", `must be a whole number from 1 to ${MAX_REQUESTS_PER_HOUR}`);
  }

  let window: TimeWindow | null = null;
  if (input.timeWindow !== null) {
    try {
      window = timeWindow(input.timeWindow);
    } catch (error) {
      if (error instanceof InvalidTimeWindowError) fail("timeWindow", error.message);
      throw error;
    }
  }

  if (!isInstant(input.activeFrom)) fail("activeFrom", "must be an instant");
  if (input.revokedAt !== null) {
    if (!isInstant(input.revokedAt)) fail("revokedAt", "must be an instant or null");
    if (input.revokedAt < input.activeFrom) fail("revokedAt", "cannot be before activeFrom");
  }

  return Object.freeze({
    id: input.id,
    workspaceId: input.workspaceId,
    agentId: input.agentId,
    version: input.version,
    purpose: trimmed,
    currency,
    period: input.period,
    periodBudget,
    singlePaymentCap,
    approvalThreshold,
    merchants,
    maxRequestsPerHour: max,
    timeWindow: window,
    activeFrom: input.activeFrom,
    revokedAt: input.revokedAt,
  });
}

/**
 * The next version: the changes applied to the current mandate, validated,
 * with a new id and activeFrom. The current mandate is not touched.
 */
export function reviseMandate(
  current: Mandate,
  changes: MandateChanges,
  newId: MandateId,
  activeFrom: Instant,
): Mandate {
  return createMandate({
    ...current,
    ...changes,
    id: newId,
    version: current.version + 1,
    activeFrom,
    revokedAt: null,
  });
}

/** A copy of the mandate revoked at `at`. Revoking twice is refused. */
export function revokeMandate(current: Mandate, at: Instant): Mandate {
  if (current.revokedAt !== null) {
    fail("revokedAt", "mandate is already revoked");
  }
  return createMandate({ ...current, revokedAt: at });
}

/** Whether the mandate is in force at `now`: started and not yet revoked. */
export function isMandateActive(mandate: Mandate, now: Instant): boolean {
  return mandate.activeFrom <= now && (mandate.revokedAt === null || now < mandate.revokedAt);
}
