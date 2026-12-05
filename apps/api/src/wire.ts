/** From a stored intent to the wire shape in @ase/contracts. Formatting happens here, at the edge. */
import type { StoredIntent } from "@ase/application";
import type { IntentResponse } from "@ase/contracts";

export function toWire(intent: StoredIntent): IntentResponse {
  return {
    id: intent.id,
    status: intent.status,
    rail: intent.rail,
    amount: { minor: intent.amount.minor.toString(), currency: intent.amount.currency },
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
    createdAt: new Date(intent.createdAt).toISOString(),
  };
}
