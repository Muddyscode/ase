/**
 * Settlement postings (ADR 0010, sections 2.5 and 2.6): what the ledger
 * records when a card is captured, voided or refunded, and when a transfer
 * or bill settles with a fee or is reversed.
 *
 * Each function returns one balanced ledger transaction. Zero legs are left
 * out (a ledger entry is never zero), and `assertPostingBalanced` checks
 * the sum again, so a mistake here throws instead of reaching the database.
 */
import { sellMinorFor } from "../fx/fx";
import { Money } from "../money/money";
import type { Currency } from "../money/currency";
import type { AccountKind } from "../ledger/ledger";
import { UnbalancedPostingError, assertPostingBalanced, type Posting } from "./funding";

/** Held with every transfer or bill on top of its amount, for the provider's fee (ADR 0010, Q3, A7). */
export const PAYOUT_FEE_RESERVE_MINOR = 100_00n;
export const PAYOUT_FEE_RESERVE: Money = Money.of(PAYOUT_FEE_RESERVE_MINOR, "NGN");

/** A card's locked quote: the naira held, the dollars bought, and the rate between them. */
export interface CardQuote {
  readonly sell: Money;
  readonly buy: Money;
  /** Kobo per dollar times 1,000,000 (ADR 0008). */
  readonly rateMicro: bigint;
}

function build(...pairs: (readonly [AccountKind, bigint, Currency])[]): Posting {
  return assertPostingBalanced(
    pairs
      .filter(([, minor]) => minor !== 0n)
      .map(([kind, minor, currency]) => ({ kind, amount: Money.of(minor, currency) })),
  );
}

function checkQuote(q: CardQuote): void {
  if (
    q.sell.currency !== "NGN" ||
    q.buy.currency !== "USD" ||
    q.sell.minor <= 0n ||
    q.buy.minor <= 0n ||
    q.rateMicro <= 0n
  ) {
    throw new UnbalancedPostingError("a card quote needs positive naira, dollars and rate");
  }
}

function positive(amount: Money, currency: Currency): void {
  if (amount.currency !== currency || amount.minor <= 0n) {
    throw new UnbalancedPostingError(`expected a positive ${currency} amount`);
  }
}

/**
 * Naira that `cents` cost at the locked rate, rounded up as the quote was
 * (ADR 0008, A4), and never more than the whole quote's naira.
 */
export function nairaForCents(q: CardQuote, cents: bigint): bigint {
  checkQuote(q);
  if (cents <= 0n) return 0n;
  if (cents >= q.buy.minor) return q.sell.minor;
  const n = sellMinorFor(cents, q.rateMicro);
  return n > q.sell.minor ? q.sell.minor : n;
}

/**
 * A capture of `captured` dollars, at most the card's dollars. The merchant
 * takes `captured`; any unused dollars come back to the wallet as naira at
 * the locked rate, so the business pays what a quote for `captured` would
 * have cost. `fx_clearing` keeps the sub-kobo difference.
 */
export function capturePosting(q: CardQuote, captured: Money): Posting {
  checkQuote(q);
  positive(captured, "USD");
  if (captured.minor > q.buy.minor) {
    throw new UnbalancedPostingError("a capture cannot exceed the card's dollars");
  }
  const unused = q.buy.minor - captured.minor;
  const back = q.sell.minor - nairaForCents(q, captured.minor);
  return build(
    ["issuer_float", -q.buy.minor, "USD"],
    ["external", captured.minor, "USD"],
    ["fx_clearing", unused, "USD"],
    ["fx_clearing", -back, "NGN"],
    ["wallet", back, "NGN"],
  );
}

/** A card that can never be charged: the whole dollars back as the whole naira, exactly. */
export function voidPosting(q: CardQuote): Posting {
  checkQuote(q);
  return build(
    ["issuer_float", -q.buy.minor, "USD"],
    ["fx_clearing", q.buy.minor, "USD"],
    ["fx_clearing", -q.sell.minor, "NGN"],
    ["wallet", q.sell.minor, "NGN"],
  );
}

/** Naira a refund of `cents` returns: rounded down, so a refund never returns more than was paid. */
export function refundNaira(q: CardQuote, cents: bigint): bigint {
  checkQuote(q);
  if (cents <= 0n) return 0n;
  // floor(cents * rate): the ceiling's partner; never more than the quote's naira.
  const n = (cents * q.rateMicro) / 100_000_000n;
  return n > q.sell.minor ? q.sell.minor : n;
}

/** A merchant refunds `refunded` dollars after a capture; they come back to the wallet as naira. */
export function refundPosting(q: CardQuote, refunded: Money): Posting {
  checkQuote(q);
  positive(refunded, "USD");
  const naira = refundNaira(q, refunded.minor);
  return build(
    ["external", -refunded.minor, "USD"],
    ["fx_clearing", refunded.minor, "USD"],
    ["fx_clearing", -naira, "NGN"],
    ["wallet", naira, "NGN"],
  );
}

/**
 * A payout settled with the provider's `fee`, out of `reserve` held at
 * funding: the fee goes to `fees`, what is left of the reserve back to the
 * wallet. A fee above the reserve takes the rest from the wallet (and the
 * caller flags it).
 */
export function feePosting(reserve: Money, fee: Money): Posting {
  positive(reserve, "NGN");
  if (fee.currency !== "NGN" || fee.minor < 0n) {
    throw new UnbalancedPostingError("a fee is zero or more naira");
  }
  return build(
    ["hold", -reserve.minor, "NGN"],
    ["fees", fee.minor, "NGN"],
    ["wallet", reserve.minor - fee.minor, "NGN"],
  );
}

/** A payout the provider confirmed came back: the money returns to the wallet. */
export function payoutReversedPosting(naira: Money): Posting {
  positive(naira, "NGN");
  return build(["external", -naira.minor, "NGN"], ["wallet", naira.minor, "NGN"]);
}

// --- Events from a rail ---------------------------------------------------------

/**
 * What a provider's webhook says, once its adapter has read it (ADR 0010,
 * 2.3). For transfers and bills it is only a hint to ask again; for cards
 * it is the record of a capture, refund or closure.
 */
export const RAIL_EVENT_KINDS = [
  "payout_update",
  "card_capture",
  "card_refund",
  "card_closed",
] as const;
export type RailEventKind = (typeof RAIL_EVENT_KINDS)[number];

export function isRailEventKind(value: unknown): value is RailEventKind {
  return typeof value === "string" && (RAIL_EVENT_KINDS as readonly string[]).includes(value);
}

export interface RailEvent {
  /** The provider's own id for this event; the same event sent twice has the same key. */
  readonly eventKey: string;
  readonly kind: RailEventKind;
  /** Our reference (`<intent id>:<attempt no>`), for payouts. */
  readonly reference: string | null;
  /** The issuer's card reference, for card events. */
  readonly cardRef: string | null;
  /** Captures and refunds: the dollars. */
  readonly amount: Money | null;
}
