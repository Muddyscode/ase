/**
 * Rails and payees (ADR 0004).
 *
 * Cards pay a merchant the agent names (a domain, checked against the
 * mandate's merchant rule; the card lock is the real defence). Transfers and
 * bills pay only a saved Payee that an owner added: the agent names a payee
 * id, never bank details. Payees are never edited; new details mean a new
 * payee, which runs the name check and the cooling-off period again.
 */
import { DomainError } from "../errors";
import type { WorkspaceId } from "../ledger/ids";
import { instant, isInstant, type Instant } from "../time/instant";

declare const brand: unique symbol;
export type PayeeId = string & { readonly [brand]: "PayeeId" };
export const PayeeId = (value: string): PayeeId => value as PayeeId;

export const RAILS = ["card", "transfer", "bill"] as const;
/** How money moves: a dollar card, a naira bank transfer, or a naira bill payment. */
export type Rail = (typeof RAILS)[number];
export const isRail = (value: unknown): value is Rail =>
  typeof value === "string" && (RAILS as readonly string[]).includes(value);

export const PAYEE_KINDS = ["bank_account", "biller"] as const;
export type PayeeKind = (typeof PAYEE_KINDS)[number];

/** Which payee kind each saved-payee rail pays. */
export const PAYEE_KIND_FOR_RAIL = { transfer: "bank_account", bill: "biller" } as const;

export const PAYEE_STATUSES = ["cooling_off", "active", "disabled"] as const;
export type PayeeStatus = (typeof PAYEE_STATUSES)[number];

/** Cooling-off is never shorter than an hour (ADR 0004, A5). */
export const MIN_COOLING_OFF_MINUTES = 60;
export const DEFAULT_COOLING_OFF_MINUTES = 24 * 60;
export const MAX_COOLING_OFF_MINUTES = 30 * 24 * 60;
export const MAX_LABEL_LENGTH = 100;
export const MAX_TAGS = 20;
export const MAX_SAVED_PAYEES_IN_RULE = 500;

const NUBAN = /^[0-9]{10}$/;
/** CBN bank codes are 3 digits; NIP institution codes are 5 or 6. */
const BANK_CODE = /^[0-9]{3,6}$/;
const BILLER_ID = /^[A-Za-z0-9_-]{1,64}$/;
const CUSTOMER_REF = /^[A-Za-z0-9-]{1,64}$/;
/** Lowercase words joined by hyphens: "riders", "power-and-internet". */
const TAG = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
export const MAX_TAG_LENGTH = 32;

interface PayeeBase {
  readonly id: PayeeId;
  readonly workspaceId: WorkspaceId;
  readonly label: string;
  readonly tags: readonly string[];
  readonly status: PayeeStatus;
  /** createdAt plus the workspace's cooling-off period. */
  readonly activeFrom: Instant;
  readonly createdAt: Instant;
}

export interface BankAccountPayee extends PayeeBase {
  readonly kind: "bank_account";
  readonly bankCode: string;
  /** 10-digit NUBAN. Stored in full (ADR 0004, A10); shown masked to approvers. */
  readonly accountNumber: string;
  /** The name the provider's name check returned. Never typed by a person. */
  readonly verifiedName: string;
}

export interface BillerPayee extends PayeeBase {
  readonly kind: "biller";
  readonly billerId: string;
  /** Meter number, smartcard number or similar. */
  readonly customerRef: string;
}

export type Payee = BankAccountPayee | BillerPayee;

export class InvalidPayeeError extends DomainError {
  readonly code = "invalid_payee";

  constructor(
    readonly field: string,
    reason: string,
  ) {
    super(`Invalid payee ${field}: ${reason}`);
  }
}

function fail(field: string, reason: string): never {
  throw new InvalidPayeeError(field, reason);
}

function text(field: string, value: unknown, max: number): string {
  if (typeof value !== "string") fail(field, "must be text");
  const t = value.trim();
  if (t === "" || t.length > max) fail(field, `must be 1 to ${max} characters`);
  return t;
}

function matches(field: string, value: unknown, pattern: RegExp, what: string): string {
  if (typeof value !== "string" || !pattern.test(value)) fail(field, `must be ${what}`);
  return value;
}

/** Validate and normalise a list of tags. Shared with mandate rules. */
export function validTags(field: string, value: unknown, max: number): readonly string[] {
  if (!Array.isArray(value)) fail(field, "must be a list");
  const list: unknown[] = value;
  if (list.length > max) fail(field, `at most ${max} tags`);
  const out: string[] = [];
  for (const t of list) {
    if (typeof t !== "string" || t.length > MAX_TAG_LENGTH || !TAG.test(t)) {
      fail(field, "tags are lowercase words joined by hyphens, at most 32 characters");
    }
    if (!out.includes(t)) out.push(t);
  }
  return Object.freeze(out);
}

/** A payee's name as a person types it: trimmed, 1 to 100 characters. */
export function payeeLabel(value: unknown): string {
  return text("label", value, MAX_LABEL_LENGTH);
}

/** A bank code and a 10-digit account number, as a person types them. */
export function bankDetails(
  bankCode: unknown,
  accountNumber: unknown,
): { readonly bankCode: string; readonly accountNumber: string } {
  return {
    bankCode: matches("bankCode", bankCode, BANK_CODE, "3 to 6 digits"),
    accountNumber: matches("accountNumber", accountNumber, NUBAN, "10 digits"),
  };
}

/**
 * Rule 13 (ADR 0016): new bank details need a person until this instant.
 * The hold starts when the new payee replaced the old one.
 */
export function bankChangeHoldEnds(changedAt: Instant, holdHours: number): Instant {
  if (!isInstant(changedAt)) fail("changedAt", "must be an instant");
  if (!Number.isSafeInteger(holdHours) || holdHours < 1) {
    fail("holdHours", "must be a whole number of hours");
  }
  return instant(changedAt + holdHours * 3_600_000);
}

/** When a payee added at `createdAt` may first be paid. */
export function payeeActiveFrom(createdAt: Instant, coolingOffMinutes: number): Instant {
  if (!isInstant(createdAt)) fail("createdAt", "must be an instant");
  if (
    !Number.isSafeInteger(coolingOffMinutes) ||
    coolingOffMinutes < MIN_COOLING_OFF_MINUTES ||
    coolingOffMinutes > MAX_COOLING_OFF_MINUTES
  ) {
    fail(
      "coolingOffMinutes",
      `must be a whole number from ${MIN_COOLING_OFF_MINUTES} to ${MAX_COOLING_OFF_MINUTES}`,
    );
  }
  return (createdAt + coolingOffMinutes * 60_000) as Instant;
}

/** Validate every field and return a frozen Payee. Throws InvalidPayeeError. */
export function createPayee(input: Payee): Payee {
  if (typeof input.id !== "string" || input.id.trim() === "") fail("id", "must be non-empty");
  if (typeof input.workspaceId !== "string" || input.workspaceId.trim() === "") {
    fail("workspaceId", "must be non-empty");
  }
  const label = text("label", input.label, MAX_LABEL_LENGTH);
  const tags = validTags("tags", input.tags, MAX_TAGS);
  if (!(PAYEE_STATUSES as readonly string[]).includes(input.status)) {
    fail("status", "must be cooling_off, active or disabled");
  }
  if (!isInstant(input.createdAt)) fail("createdAt", "must be an instant");
  if (!isInstant(input.activeFrom)) fail("activeFrom", "must be an instant");
  if (input.activeFrom < input.createdAt) fail("activeFrom", "cannot be before createdAt");
  const base = {
    id: input.id,
    workspaceId: input.workspaceId,
    label,
    tags,
    status: input.status,
    activeFrom: input.activeFrom,
    createdAt: input.createdAt,
  };

  // `kind` is read as unknown: rows from the database are not trusted.
  const kind: unknown = input.kind;
  if (kind === "bank_account") {
    const p = input as BankAccountPayee;
    return Object.freeze({
      ...base,
      kind,
      bankCode: matches("bankCode", p.bankCode, BANK_CODE, "3 to 6 digits"),
      accountNumber: matches("accountNumber", p.accountNumber, NUBAN, "a 10-digit NUBAN"),
      verifiedName: text("verifiedName", p.verifiedName, MAX_LABEL_LENGTH),
    });
  }
  if (kind === "biller") {
    const p = input as BillerPayee;
    return Object.freeze({
      ...base,
      kind,
      billerId: matches("billerId", p.billerId, BILLER_ID, "letters, digits, _ or -"),
      customerRef: matches("customerRef", p.customerRef, CUSTOMER_REF, "letters, digits or -"),
    });
  }
  return fail("kind", "must be bank_account or biller");
}

/** Whether a payee may be paid at `now`: not disabled, and past cooling-off. */
export function isPayeeUsable(payee: Payee, now: Instant): boolean {
  return payee.status !== "disabled" && payee.activeFrom <= now;
}

/** "0123456789" becomes "******6789". The only form approvers see. */
export function maskAccountNumber(accountNumber: string): string {
  return `${"*".repeat(Math.max(0, accountNumber.length - 4))}${accountNumber.slice(-4)}`;
}
