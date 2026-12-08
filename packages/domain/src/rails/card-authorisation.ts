/**
 * Real-time card authorisation (ADR 0004 section 2.7, ADR 0009 section 2.5).
 *
 * The issuer asks before it approves a charge. Every condition must hold;
 * anything unexpected declines. A charge Àṣẹ did not answer in time is
 * declined by the issuer (fail closed), which the adapter enforces.
 */
import type { Instant } from "../time/instant";

export type CardStatus = "active" | "frozen" | "closed";
export type CardKind = "single_use" | "recurring";

export interface CardForAuthorisation {
  readonly status: CardStatus;
  readonly kind: CardKind;
  /** The merchant domain the card is locked to. */
  readonly merchant: string;
  /** Cents. */
  readonly limitMinor: bigint;
  readonly expiresAt: Instant;
}

export interface ChargeRequest {
  readonly merchant: string;
  /** Cents. */
  readonly amountMinor: bigint;
  readonly currency: string;
}

export type DeclineReason =
  | "card_not_active"
  | "card_expired"
  | "wrong_merchant"
  | "over_limit"
  | "bad_amount"
  | "already_used"
  | "mandate_revoked"
  | "recurring_not_supported";

export type AuthorisationAnswer =
  { readonly outcome: "approve" } | { readonly outcome: "decline"; readonly reason: DeclineReason };

export interface AuthorisationContext {
  readonly now: Instant;
  /** Approved charges this card already has. */
  readonly priorApprovals: number;
  readonly mandateRevoked: boolean;
}

const decline = (reason: DeclineReason): AuthorisationAnswer => ({ outcome: "decline", reason });

/** Exact merchant match, ignoring case and one trailing dot, as domains compare. */
const sameMerchant = (a: string, b: string): boolean =>
  a.toLowerCase().replace(/\.$/, "") === b.toLowerCase().replace(/\.$/, "");

export function authoriseCharge(
  card: CardForAuthorisation,
  charge: ChargeRequest,
  ctx: AuthorisationContext,
): AuthorisationAnswer {
  if (card.status !== "active") return decline("card_not_active");
  if (ctx.now > card.expiresAt) return decline("card_expired");
  if (ctx.mandateRevoked) return decline("mandate_revoked");
  // Recurring cards are checked against the mandate's current version, which
  // arrives with recurring issuance (ADR 0009, Q4: Unit 9). Until then, decline.
  if (card.kind !== "single_use") return decline("recurring_not_supported");
  if (charge.currency !== "USD" || charge.amountMinor <= 0n) return decline("bad_amount");
  if (!sameMerchant(card.merchant, charge.merchant)) return decline("wrong_merchant");
  if (charge.amountMinor > card.limitMinor) return decline("over_limit");
  if (ctx.priorApprovals > 0) return decline("already_used");
  return { outcome: "approve" };
}
