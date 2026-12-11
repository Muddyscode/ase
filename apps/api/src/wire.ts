/** From a stored intent to the wire shape in @ase/contracts. Formatting happens here, at the edge. */
import type { StoredIntent } from "@ase/application";
import type { IntentResponse } from "@ase/contracts";
import { rateDecimal, type Money, type SealedEntry } from "@ase/domain";

const iso = (ms: number): string => new Date(ms).toISOString();
const money = (m: Money) => ({ minor: m.minor.toString(), currency: m.currency });

export function toWire(intent: StoredIntent): IntentResponse {
  return {
    id: intent.id,
    status: intent.status,
    rail: intent.rail,
    amount: money(intent.amount),
    merchant: intent.merchant,
    payeeId: intent.payeeId,
    task: intent.task,
    reason: intent.reason,
    decision:
      intent.decision === null
        ? null
        : {
            outcome: intent.decision.outcome,
            checks: intent.decision.checks.map((c) => ({
              rule: c.rule,
              outcome: c.outcome,
              code: c.code,
              message: c.message,
              // Sorted keys, so a replay read back from jsonb is byte-identical
              // to the first answer.
              details: Object.fromEntries(
                Object.entries(c.details).sort(([x], [y]) => (x < y ? -1 : x > y ? 1 : 0)),
              ),
            })),
          },
    fx:
      intent.fx === null
        ? null
        : {
            rate: rateDecimal(intent.fx.rateMicro),
            rateMicro: intent.fx.rateMicro.toString(),
            sell: money(intent.fx.sell),
            buy: money(intent.fx.buy),
            source: intent.fx.source,
            rateAsOf: iso(intent.fx.rateAsOf),
            expiresAt: iso(intent.fx.expiresAt),
            lockedAt: intent.fx.lockedAt === null ? null : iso(intent.fx.lockedAt),
          },
    createdAt: iso(intent.createdAt),
  };
}

/**
 * One receipt chain entry, for agents and people alike. seq values are bigint; on the wire they are decimal strings, like money. */
export function entryWire(e: SealedEntry) {
  return {
    seq: e.seq.toString(),
    kind: e.kind,
    intentId: e.intentId,
    receiptSeq: e.receiptSeq === null ? null : e.receiptSeq.toString(),
    // The exact bytes that were hashed; verify against these, not `body`.
    canonical: e.canonical,
    body: JSON.parse(e.canonical) as unknown,
    hash: e.hash,
    prevHash: e.prevHash,
    signature: e.signature,
    keyId: e.keyId,
  };
}
