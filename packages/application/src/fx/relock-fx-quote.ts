/**
 * RelockFxQuote (ADR 0008, section 2.7).
 *
 * A card intent that went to a person has a quote that is usually long
 * expired by the time they approve. Approving needs a price that is good
 * now, so this use case:
 *   - locks the newest quote if it is still within its 60 s and within
 *     tolerance of the first quote (or is the quote the person accepted);
 *   - otherwise writes a fresh quote and compares its rate with the
 *     intent's first quote (the reference: what the decision saw). Within
 *     the workspace's tolerance it is locked; beyond it, or with no usable
 *     rate, nothing is locked and an engine decision records why. The
 *     person then approves again, at the new price.
 *
 * It never changes the intent's status: approving is the approval flow's
 * job (Unit 12), which will call this in the same request.
 */
import {
  fxRateCheck,
  isQuoteExpired,
  lockQuote,
  quoteFor,
  rateMovedBeyond,
  rateProblem,
  withFxCheck,
  type FxQuote,
  type FxUnavailableReason,
  type IntentId,
  type IntentStatus,
  type WorkspaceId,
} from "@ase/domain";
import type {
  Clock,
  FxProvider,
  FxStore,
  FxTransaction,
  StoredDecision,
  StoredIntent,
  StoredQuote,
  Timer,
} from "../ports";
import { askRate } from "../intents/decide";

export type RelockResult =
  | { readonly kind: "not_found" }
  | { readonly kind: "not_card" }
  | { readonly kind: "not_awaiting_approval"; readonly status: IntentStatus }
  | { readonly kind: "already_locked"; readonly quote: StoredQuote }
  /**
   * An earlier approver's lock is older than its 60 s and the rate has moved
   * beyond tolerance since. A quote locks once, so this payment can't be
   * priced again: it is declined and the agent asks anew.
   */
  | { readonly kind: "locked_price_moved"; readonly quote: StoredQuote }
  /** `requoted` is false when the newest quote was still fresh enough to lock. */
  | { readonly kind: "locked"; readonly quote: StoredQuote; readonly requoted: boolean }
  /** The done-when: beyond tolerance, nothing is locked and a person decides again. */
  | {
      readonly kind: "rate_moved";
      readonly quote: StoredQuote;
      readonly decision: StoredDecision;
    }
  | {
      readonly kind: "rate_unavailable";
      readonly reason: FxUnavailableReason;
      readonly decision: StoredDecision;
    };

export interface RelockOptions {
  /**
   * The quote the person was shown and accepted. Only this lets a price
   * beyond tolerance be locked, and only while it is unexpired: the approval
   * flow (Unit 12) passes it when the person approves at the new price.
   */
  readonly confirmedQuoteId?: string;
}

export interface RelockDeps {
  readonly store: FxStore;
  readonly clock: Clock;
  readonly fx: FxProvider;
  readonly timer: Timer;
  readonly onFxUnavailable?: (reason: FxUnavailableReason) => void;
}

export function relockFxQuote({ store, clock, fx, timer, onFxUnavailable }: RelockDeps) {
  return async (
    workspaceId: WorkspaceId,
    intentId: IntentId,
    options: RelockOptions = {},
  ): Promise<RelockResult> => {
    // The rate is asked for outside the transaction, as on submit.
    const answer = await askRate(fx, timer);

    return store.inWorkspace(workspaceId, async (tx) => {
      const seen = await tx.findIntentById(intentId);
      if (seen === null) return { kind: "not_found" };
      // Serialise with every other decision for this agent, then read again.
      await tx.lockAgent(seen.agentId);
      const intent = await tx.findIntentById(intentId);
      if (intent === null) return { kind: "not_found" };
      if (intent.rail !== "card") return { kind: "not_card" };

      const quotes = await tx.quotesFor(intentId);
      const locked = quotes.find((q) => q.lockedAt !== null);
      // Decided already: the lock is history, whatever the rate does now.
      if (locked !== undefined && intent.status !== "awaiting_approval") {
        return { kind: "already_locked", quote: locked };
      }
      if (intent.status !== "awaiting_approval") {
        return { kind: "not_awaiting_approval", status: intent.status };
      }
      const now = clock.now();
      const tolerance = await tx.fxToleranceBps();
      if (locked !== undefined) {
        // Two people approve a large payment, perhaps hours apart. The second
        // yes counts only while the first one's price is still about right.
        if (!isQuoteExpired(locked, now)) return { kind: "already_locked", quote: locked };
        if (answer.rate === undefined)
          return noRate(tx, intent, answer.unavailable, onFxUnavailable);
        const stale = rateProblem(answer.rate, now);
        if (stale !== null) return noRate(tx, intent, stale, onFxUnavailable);
        return rateMovedBeyond(locked.rateMicro, answer.rate.rateMicro, tolerance)
          ? { kind: "locked_price_moved", quote: locked }
          : { kind: "already_locked", quote: locked };
      }
      // The reference is the first quote, so small re-quotes cannot walk the
      // price away from what the decision saw (A11).
      const firstRate = quotes[0]?.rateMicro ?? null;

      // Still within its 60 s: lock that price, but only if it is within
      // tolerance of the first quote, or it is the very quote the person
      // accepted. Found in review (R1): a quote that had just failed the
      // tolerance was otherwise locked by a second call a second later.
      const confirmed = quotes.find((q) => q.id === options.confirmedQuoteId);
      const candidate = confirmed ?? quotes.at(-1);
      if (candidate !== undefined && !isQuoteExpired(candidate, now)) {
        const acceptable =
          candidate === confirmed ||
          firstRate === null ||
          !rateMovedBeyond(firstRate, candidate.rateMicro, tolerance);
        // Clocks on two instances can differ by a few ms; never lock "before"
        // the quote existed (R2). The database still refuses a late lock.
        const lockAt = now < candidate.quotedAt ? candidate.quotedAt : now;
        if (acceptable && (await tx.lockQuote(candidate.id, lockAt))) {
          return { kind: "locked", quote: { ...candidate, lockedAt: lockAt }, requoted: false };
        }
        // Expired in between (the database's clock is the last word), or
        // moved and not accepted: quote again and judge the fresh price.
      }

      const unavailable = (reason: FxUnavailableReason) =>
        noRate(tx, intent, reason, onFxUnavailable);
      if (answer.rate === undefined) return unavailable(answer.unavailable);
      const problem = rateProblem(answer.rate, now);
      if (problem !== null) return unavailable(problem);
      let fresh: FxQuote;
      try {
        fresh = quoteFor(intent.amount, answer.rate, now);
      } catch {
        return unavailable("out_of_range");
      }

      // No first quote (the rate was unavailable when decided): the person
      // sees this price now.
      const reference = firstRate ?? fresh.rateMicro;
      if (rateMovedBeyond(reference, fresh.rateMicro, tolerance)) {
        const quote = await tx.saveQuote(intentId, fresh);
        const check = fxRateCheck({
          kind: "moved",
          referenceRateMicro: reference,
          quote,
          toleranceBps: tolerance,
        });
        const decision = withFxCheck(decisionOf(intent), check);
        await tx.recordDecision(intentId, decision);
        return { kind: "rate_moved", quote, decision };
      }

      const result = lockQuote(fresh, now);
      if (result.kind !== "locked")
        throw new Error(`a new quote could not be locked: ${result.kind}`);
      const quote = await tx.saveQuote(intentId, result.quote);
      return { kind: "locked", quote, requoted: true };
    });
  };
}

function decisionOf(intent: StoredIntent): StoredDecision {
  // An intent awaiting approval always has its engine decision.
  if (intent.decision === null) throw new Error(`intent ${intent.id} has no decision`);
  return intent.decision;
}

async function noRate(
  tx: FxTransaction,
  intent: StoredIntent,
  reason: FxUnavailableReason,
  onFxUnavailable: ((reason: FxUnavailableReason) => void) | undefined,
): Promise<RelockResult> {
  onFxUnavailable?.(reason);
  const decision = withFxCheck(decisionOf(intent), fxRateCheck({ kind: "unavailable", reason }));
  await tx.recordDecision(intent.id, decision);
  return { kind: "rate_unavailable", reason, decision };
}
