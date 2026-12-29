/**
 * The ledger postings of execution (ADR 0009, section 2.4).
 *
 * Each function returns the legs of one ledger transaction, by account kind.
 * Every result sums to zero per currency; `assertPostingBalanced` checks it again so
 * a mistake here throws instead of reaching the database.
 */
import type { AccountKind } from "../ledger/ledger";
import type { Money } from "../money/money";
import type { Currency } from "../money/currency";
import { DomainError } from "../errors";

export class UnbalancedPostingError extends DomainError {
  readonly code = "unbalanced_posting";
}

export interface PostingLeg {
  readonly kind: AccountKind;
  readonly amount: Money;
}

export type Posting = readonly PostingLeg[];

export function assertPostingBalanced(posting: Posting): Posting {
  if (posting.length < 2) throw new UnbalancedPostingError("a posting needs at least two legs");
  const sums = new Map<Currency, bigint>();
  for (const leg of posting) {
    if (leg.amount.minor === 0n) throw new UnbalancedPostingError("a leg cannot be zero");
    sums.set(leg.amount.currency, (sums.get(leg.amount.currency) ?? 0n) + leg.amount.minor);
  }
  for (const [currency, sum] of sums) {
    if (sum !== 0n) throw new UnbalancedPostingError(`${currency} legs sum to ${sum}, not zero`);
  }
  return Object.freeze(posting.map((l) => Object.freeze({ ...l })));
}

function positive(amount: Money, currency: Currency): void {
  if (amount.currency !== currency || amount.minor <= 0n) {
    throw new UnbalancedPostingError(`expected a positive ${currency} amount`);
  }
}

const legs = (...pairs: [AccountKind, Money][]): Posting =>
  assertPostingBalanced(pairs.map(([kind, amount]) => ({ kind, amount })));

/** Funding: the wallet moves `naira` into the hold. */
export function holdPosting(naira: Money): Posting {
  positive(naira, "NGN");
  return legs(["wallet", naira.negate()], ["hold", naira]);
}

/** Nothing was paid: the hold goes back to the wallet. */
export function releasePosting(naira: Money): Posting {
  positive(naira, "NGN");
  return legs(["hold", naira.negate()], ["wallet", naira]);
}

/** A card was issued: the hold is converted at the locked rate onto the issuer float. */
export function cardIssuedPosting(naira: Money, dollars: Money): Posting {
  positive(naira, "NGN");
  positive(dollars, "USD");
  return legs(
    ["hold", naira.negate()],
    ["fx_clearing", naira],
    ["fx_clearing", dollars.negate()],
    ["issuer_float", dollars],
  );
}

/** A transfer or bill succeeded: the money left the workspace's balance. */
export function payoutPosting(naira: Money): Posting {
  positive(naira, "NGN");
  return legs(["hold", naira.negate()], ["external", naira]);
}

/** Sandbox top-up from outside (an owner refilling a sandbox; never live). */
export function topUpPosting(naira: Money): Posting {
  positive(naira, "NGN");
  return legs(["external", naira.negate()], ["wallet", naira]);
}
