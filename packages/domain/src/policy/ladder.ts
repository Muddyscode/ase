/**
 * The approval ladder (ADR 0016, rules 11 to 13; migration 0022).
 *
 * One ladder per workspace, versioned like mandates: an edit is a new
 * version and the newest applies. This module holds what an owner may set
 * and the limits on it. Which person approves a given payment is decided
 * with the approvals (ADR 0018, 4.5).
 */
import { DomainError } from "../errors";
import { Money } from "../money/money";
import type { Instant } from "../time/instant";

/** ₦5,000,000: the most one approver can approve alone by default. */
export const DEFAULT_SINGLE_APPROVER_MAX_MINOR = 500_000_000n;
/** Rule 13: night is 22:00 to 06:00. Fixed; not something an owner sets. */
export const NIGHT_STARTS = "22:00";
export const NIGHT_ENDS = "06:00";
/** Rule 13: at least 24 hours, at most a week (migration 0022). */
export const MIN_BANK_CHANGE_HOLD_HOURS = 24;
export const MAX_BANK_CHANGE_HOLD_HOURS = 168;

export interface LadderSettings {
  /** Above this, the owner approves and a second person confirms. NGN. */
  readonly singleApproverMax: Money;
  /** An IANA time zone, such as Africa/Lagos. */
  readonly timezone: string;
  readonly bankChangeHoldHours: number;
}

export interface ApprovalLadder extends LadderSettings {
  readonly version: number;
  readonly nightStarts: string;
  readonly nightEnds: string;
  readonly createdAt: Instant;
}

export class InvalidLadderError extends DomainError {
  readonly code = "invalid_ladder";

  constructor(
    readonly field: keyof LadderSettings,
    reason: string,
  ) {
    super(`Invalid ladder ${field}: ${reason}`);
  }
}

/** Whether the runtime knows this time zone. */
export function isTimeZone(name: string): boolean {
  if (name.trim() === "" || name.length > 64) return false;
  try {
    new Intl.DateTimeFormat("en", { timeZone: name });
    return true;
  } catch {
    return false;
  }
}

/** Checks what an owner sets. Throws InvalidLadderError. */
export function ladderSettings(input: LadderSettings): LadderSettings {
  if (!(input.singleApproverMax instanceof Money) || input.singleApproverMax.currency !== "NGN") {
    throw new InvalidLadderError("singleApproverMax", "must be naira");
  }
  if (!input.singleApproverMax.isPositive()) {
    throw new InvalidLadderError("singleApproverMax", "must be more than zero");
  }
  if (!isTimeZone(input.timezone)) {
    throw new InvalidLadderError("timezone", `unknown time zone ${input.timezone}`);
  }
  const hold = input.bankChangeHoldHours;
  if (
    !Number.isSafeInteger(hold) ||
    hold < MIN_BANK_CHANGE_HOLD_HOURS ||
    hold > MAX_BANK_CHANGE_HOLD_HOURS
  ) {
    throw new InvalidLadderError(
      "bankChangeHoldHours",
      `must be a whole number from ${MIN_BANK_CHANGE_HOLD_HOURS} to ${MAX_BANK_CHANGE_HOLD_HOURS}`,
    );
  }
  return Object.freeze({
    singleApproverMax: input.singleApproverMax,
    timezone: input.timezone,
    bankChangeHoldHours: hold,
  });
}
