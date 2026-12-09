/**
 * Real-time card authorisation (ADR 0009, section 2.5). The issuer asks
 * before it approves a charge; Àṣẹ answers from its own records and writes
 * every answer down. Anything it cannot check is a decline.
 */
import {
  authoriseCharge,
  type AuthorisationAnswer,
  type ChargeRequest,
  type Instant,
  type ProviderId,
} from "@ase/domain";
import type { Clock } from "../ports";
import type { CardMetadata, ExecTransaction, ExecutionStore, StoredCard } from "./ports";

/**
 * Decide one charge on `card` from our records, and freeze a single-use
 * card once its charge is approved. The caller records the answer.
 */
export async function decideCharge(
  tx: ExecTransaction,
  card: StoredCard,
  charge: ChargeRequest,
  now: Instant,
): Promise<AuthorisationAnswer> {
  const answer = authoriseCharge(card, charge, {
    now,
    priorApprovals: await tx.approvedCharges(card.id),
    mandateRevoked: await tx.mandateRevoked(card.mandateId),
  });
  if (answer.outcome === "approve" && card.kind === "single_use") {
    await tx.enqueue("freeze_card", { issuer_id: card.issuerId, card_ref: card.cardRef }, now);
  }
  return answer;
}

/** The issuer must have an answer within this; the mock declines after it. */
export const AUTHORISATION_DEADLINE_MS = 2_000;

export interface AuthoriseDeps {
  readonly store: ExecutionStore;
  readonly clock: Clock;
}

export function authoriseCardCharge({ store, clock }: AuthoriseDeps) {
  return async (
    metadata: CardMetadata,
    issuerId: ProviderId,
    cardRef: string,
    charge: ChargeRequest,
  ): Promise<AuthorisationAnswer> =>
    store.inWorkspace(metadata.workspaceId, async (tx) => {
      const card = await tx.findCardByRef(issuerId, cardRef);
      // A card we did not issue for this intent: nothing to record against.
      if (card === null || card.intentId !== metadata.intentId) {
        return { outcome: "decline", reason: "card_not_active" } as const;
      }
      // card_authorisations holds positive dollar amounts only; anything else is refused unrecorded.
      if (charge.currency !== "USD" || charge.amountMinor <= 0n) {
        return { outcome: "decline", reason: "bad_amount" } as const;
      }
      const now = clock.now();
      const answer = await decideCharge(tx, card, charge, now);
      await tx.recordAuthorisation(card, charge, answer, now);
      return answer;
    });
}
