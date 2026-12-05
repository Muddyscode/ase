/**
 * SubmitSpendIntent (ADR 0006, 2.5; ADR 0007, 2.1).
 *
 * Three steps, so Claude is never asked while the agent's row is locked:
 *   1. Transaction 1: lock, idempotency, hard rules. A hard block, or a
 *      cached intent check, finishes here. Otherwise the intent is recorded
 *      as `evaluating` and the lock is released.
 *   2. Claude, outside any transaction, cut off at 1.5 s.
 *   3. Transaction 2: lock again, run the hard rules again with fresh
 *      numbers, the anomaly checks, merge, write the one decision.
 */
import {
  PayeeId,
  SKIPPED_INTENT_CHECK,
  decisionPath,
  failedIntentCheck,
  instant,
  isIntentVerdict,
  isPlainDomain,
  mergeDecision,
  normaliseMerchant,
  skippedAnomalies,
  Money,
  type Currency,
  type IntentCheck,
  type Rail,
  type SpendRequest,
} from "@ase/domain";
import type {
  Clock,
  IntentChecker,
  IntentQuestion,
  IntentStore,
  KeyHasher,
  StoredIntent,
  Timer,
} from "../ports";
import type { AuthenticatedAgent } from "./authenticate-agent";
import {
  INTENT_CACHE_TTL_MS,
  anomaliesFor,
  askChecker,
  finishEvaluation,
  isStuck,
  judge,
  questionFor,
  questionHash,
} from "./decide";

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
  /** A replay while the first request is still with Claude: answer 202 (ADR 0007, 2.6). */
  | { readonly kind: "evaluating"; readonly intent: StoredIntent }
  | { readonly kind: "key_reused" };

/** A use-case input that cannot be judged (the API validated it, so this is a bug). */
export class InvalidSubmitCommandError extends Error {}

export interface SubmitDeps {
  readonly store: IntentStore;
  readonly clock: Clock;
  readonly checker: IntentChecker;
  readonly hasher: KeyHasher;
  readonly timer: Timer;
}

/** What transaction 1 leaves for steps 2 and 3. */
type FirstStep =
  | { readonly done: SubmitResult }
  | {
      readonly done?: undefined;
      readonly intent: StoredIntent;
      readonly question: IntentQuestion;
      readonly hash: string;
    };

export function submitSpendIntent({ store, clock, checker, hasher, timer }: SubmitDeps) {
  return async (cmd: SubmitCommand): Promise<SubmitResult> => {
    const workspaceId = cmd.agent.workspaceId;
    const agentId = cmd.agent.agentId;

    // Step 1.
    const first = await store.inWorkspace(workspaceId, async (tx): Promise<FirstStep> => {
      const agent = await tx.lockAgent(agentId);
      if (agent === null) throw new Error("authenticated agent not found in its workspace");
      const now = clock.now();

      // After the lock: a twin request that got here first has committed.
      const existing = await tx.findByIdempotencyKey(agentId, cmd.idempotencyKey);
      if (existing !== null) {
        if (existing.requestHash !== cmd.requestHash) return { done: { kind: "key_reused" } };
        if (isStuck(existing, now)) {
          const intent = await finishEvaluation(tx, agent, existing, timedOut(), now);
          return { done: { kind: "replayed", intent } };
        }
        return {
          done: {
            kind: existing.status === "evaluating" ? "evaluating" : "replayed",
            intent: existing,
          },
        };
      }

      const amount = Money.of(cmd.amountMinor, cmd.currency);
      const request = toSpendRequest(cmd, amount);
      const { mandate, payee, hard } = await judge(tx, agent, request, now, null);
      const base = {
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
      };

      // A hard block is final: Claude is not asked (A1).
      if (hard.outcome === "block" || mandate === null) {
        const decision = mergeDecision(hard, SKIPPED_INTENT_CHECK, skippedAnomalies());
        const intent = await tx.record({ ...base, path: decisionPath(decision.outcome), decision });
        return { done: { kind: "created", intent } };
      }

      const hash = questionHash(hasher, mandate, request, cmd.task, cmd.reason);
      const cached = await tx.findCachedIntentCheck(hash, instant(now - INTENT_CACHE_TTL_MS));
      if (cached !== null) {
        const check: IntentCheck = { result: cached.verdict, ...cached, cached: true };
        const decision = mergeDecision(hard, check, await anomaliesFor(tx, request, now, null));
        const intent = await tx.record({ ...base, path: decisionPath(decision.outcome), decision });
        return { done: { kind: "created", intent } };
      }

      const intent = await tx.record({
        ...base,
        path: ["submitted", "evaluating"],
        decision: null,
      });
      return { intent, question: questionFor(mandate, payee, request, cmd.task, cmd.reason), hash };
    });
    if (first.done !== undefined) return first.done;

    // Step 2: no transaction, no lock.
    const check = await askChecker(checker, timer, first.question);

    // Step 3.
    const intent = await store.inWorkspace(workspaceId, async (tx) => {
      const agent = await tx.lockAgent(agentId);
      if (agent === null) throw new Error("authenticated agent not found in its workspace");
      const now = clock.now();
      // Only real verdicts are cached (ADR 0007, 2.5).
      if (isIntentVerdict(check.result) && check.reason !== null && check.model !== null) {
        await tx.saveIntentCheck(
          first.hash,
          { verdict: check.result, reason: check.reason, model: check.model },
          now,
        );
      }
      const current = await tx.findIntent(agentId, first.intent.id);
      if (current === null) throw new Error("the evaluating intent disappeared");
      // A reader may have finished it as stuck meanwhile; that decision stands.
      if (current.status !== "evaluating") return current;
      return finishEvaluation(tx, agent, current, check, now);
    });
    return { kind: "created", intent };
  };
}

const timedOut = (): IntentCheck => failedIntentCheck("timeout", null);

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
