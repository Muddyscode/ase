/**
 * SubmitSpendIntent (ADR 0006, section 2.5).
 *
 * One transaction per request: lock the agent, check the idempotency key,
 * gather what the hard rules need, decide, and record every step. Until
 * Unit 6 the hard rules decide alone (A4).
 */
import {
  Money,
  PayeeId,
  decisionPath,
  evaluateHardRules,
  instant,
  isPlainDomain,
  normaliseMerchant,
  periodWindow,
  type Currency,
  type Rail,
  type SpendRequest,
} from "@ase/domain";
import type { Clock, IntentStore, StoredIntent } from "../ports";
import type { AuthenticatedAgent } from "./authenticate-agent";

export interface SubmitCommand {
  readonly agent: AuthenticatedAgent;
  readonly idempotencyKey: string;
  /** SHA-256 of the canonical request body, computed at the edge. */
  readonly requestHash: string;
  readonly rail: Rail;
  readonly amountMinor: bigint;
  readonly currency: Currency;
  /** Cards only. */
  readonly merchant: string | null;
  /** Transfers and bills only. */
  readonly payeeId: string | null;
  readonly task: string;
  readonly reason: string;
}

export type SubmitResult =
  | { readonly kind: "created"; readonly intent: StoredIntent }
  | { readonly kind: "replayed"; readonly intent: StoredIntent }
  | { readonly kind: "key_reused" };

const HOUR_MS = 3_600_000;

/** A use-case input that cannot be judged (the API validated it, so this is a bug). */
export class InvalidSubmitCommandError extends Error {}

export function submitSpendIntent(store: IntentStore, clock: Clock) {
  return (cmd: SubmitCommand): Promise<SubmitResult> =>
    store.inWorkspace(cmd.agent.workspaceId, async (tx) => {
      const agentId = cmd.agent.agentId;
      const agent = await tx.lockAgent(agentId);
      if (agent === null) throw new Error("authenticated agent not found in its workspace");

      // After the lock: a twin request that got here first has committed.
      const existing = await tx.findByIdempotencyKey(agentId, cmd.idempotencyKey);
      if (existing !== null) {
        return existing.requestHash === cmd.requestHash
          ? { kind: "replayed", intent: existing }
          : { kind: "key_reused" };
      }

      const now = clock.now();
      const amount = Money.of(cmd.amountMinor, cmd.currency);
      const request = toSpendRequest(cmd, amount);
      const mandate = await tx.mandateInForce(agentId, now);
      const payee = request.rail === "card" ? null : await tx.findPayee(request.payeeId);
      const requestsInLastHour = await tx.countRequestsSince(agentId, instant(now - HOUR_MS));
      const periodSpent =
        mandate === null
          ? Money.zero(cmd.currency)
          : await tx.committedSpend(agentId, mandate.currency, periodWindow(mandate.period, now));

      const decision = evaluateHardRules({
        request,
        agent,
        mandate,
        payee,
        usage: { periodSpent, requestsInLastHour },
        now,
      });

      const intent = await tx.record({
        agentId,
        mandateId: mandate?.id ?? null,
        idempotencyKey: cmd.idempotencyKey,
        requestHash: cmd.requestHash,
        rail: cmd.rail,
        amount,
        merchant: request.rail === "card" ? request.merchant : null,
        payeeId: request.rail === "card" ? null : request.payeeId,
        task: cmd.task,
        reason: cmd.reason,
        createdAt: now,
        path: decisionPath(decision.outcome),
        decision: { outcome: decision.outcome, checks: decision.checks },
      });
      return { kind: "created", intent };
    });
}

function toSpendRequest(cmd: SubmitCommand, amount: Money): SpendRequest {
  if (cmd.rail === "card") {
    if (cmd.merchant === null || cmd.payeeId !== null) {
      throw new InvalidSubmitCommandError("a card payment names a merchant and no payee");
    }
    // Store the merchant the card will be locked to ("vercel.com"), not how
    // the agent spelled it ("VERCEL.COM"). Anything that is not a plain
    // domain is kept as written, so the owner sees it, and the rule blocks it.
    const normalised = normaliseMerchant(cmd.merchant);
    const merchant = isPlainDomain(normalised) ? normalised : cmd.merchant;
    return { agentId: cmd.agent.agentId, amount, rail: "card", merchant };
  }
  if (cmd.payeeId === null || cmd.merchant !== null) {
    throw new InvalidSubmitCommandError("a transfer or bill names a saved payee and no merchant");
  }
  return { agentId: cmd.agent.agentId, amount, rail: cmd.rail, payeeId: PayeeId(cmd.payeeId) };
}
