/**
 * SubmitSpendIntent (ADR 0006, 2.5; ADR 0007, 2.1).
 *
 * Three steps, so Claude is never asked while the agent's row is locked:
 *   0. For a card, ask the FX provider for the rate, outside any
 *      transaction (ADR 0008, 2.5).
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
  type FxUnavailableReason,
  type IntentCheck,
  type Instant,
  type Rail,
  type SpendRequest,
  type WorkspaceId,
  type OwnerPass,
} from "@ase/domain";
import type {
  ClaudeMeter,
  ClaudeUsage,
  Clock,
  FxProvider,
  IntentChecker,
  IntentQuestion,
  IntentStore,
  KeyGrant,
  KeyHasher,
  NewIntent,
  PaymentTarget,
  StoredIntent,
  Timer,
} from "../ports";
import type { AuthenticatedAgent } from "./authenticate-agent";
import {
  INTENT_CACHE_TTL_MS,
  NOT_QUOTED,
  anomaliesFor,
  askChecker,
  askRate,
  authorisedAhead,
  authorityOf,
  finishEvaluation,
  fxFor,
  isStuck,
  judge,
  lastWord,
  questionFor,
  questionHash,
  quoteToStore,
} from "./decide";
import { lagosDayStart, overPerDayLimit, overPerPaymentLimit } from "./key-limits";

/**
 * A person's yes, given before the payment was made, as its caller states it
 * (unit 68). The engine never looks up where it came from, so every kind of
 * bill is judged by the same check: a repeating payment states its approved
 * terms, and a supplier's bill will state the account the owner said yes to
 * and what is left of its week (unit 65).
 *
 * Only Àṣẹ's own schedules state one. Nothing an agent or a person sends to
 * the API becomes one, and the database refuses one off the payments desk
 * (0043; unit 65 widens that to the supplier agent).
 */
export interface AuthorisedAhead {
  /** Who the yes was for. A payment to anyone else is refused as a bug. */
  readonly payTo: PaymentTarget;
  /**
   * The most this one payment may be, in minor units of its currency. It
   * replaces the approval threshold both ways: up to it nobody is asked
   * again, above it a person is. Zero: always ask.
   */
  readonly upToMinor: bigint;
  /** The owner who confirmed the bank's name for the payee at set-up (rule 2). */
  readonly payeeConfirmedBy?: string;
  /** An owner's yes to this one payment past some limits (unit 61, and rule 3). */
  readonly ownerPass?: OwnerPass;
}

export interface SubmitCommand {
  readonly agent: AuthenticatedAgent;
  /** The key the agent signed in with, for its limits (rule 41). None: no key limits. */
  readonly key?: KeyGrant;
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
  /** The person who prepared it, when the agent is the payments desk (0028). */
  readonly preparedBy?: string;
  /**
   * What a person authorised before this payment was made. None: nobody did,
   * so it is judged as a payment asked for now.
   */
  readonly authorised?: AuthorisedAhead;
}

export type SubmitResult =
  | { readonly kind: "created"; readonly intent: StoredIntent }
  | { readonly kind: "replayed"; readonly intent: StoredIntent }
  /** A replay while the first request is still with Claude: answer 202 (ADR 0007, 2.6). */
  | { readonly kind: "evaluating"; readonly intent: StoredIntent }
  | { readonly kind: "key_reused" }
  /** A sandbox made its daily number of intents (ADR 0015, rule 14). A replay is still answered. */
  | { readonly kind: "daily_limit"; readonly limit: number }
  /**
   * Above one of the key's limits (ADR 0018, 4.1): refused before the engine
   * and not recorded. Both amounts in kobo: for "day", the amount is today's
   * total with this payment. A replay is still answered.
   */
  | {
      readonly kind: "key_limit";
      readonly window: "payment" | "day";
      readonly limitMinor: bigint;
      readonly amountMinor: bigint;
    };

/** A use-case input that cannot be judged (the API validated it, so this is a bug). */
export class InvalidSubmitCommandError extends Error {}

export interface SubmitDeps {
  readonly store: IntentStore;
  readonly clock: Clock;
  readonly checker: IntentChecker;
  readonly hasher: KeyHasher;
  readonly timer: Timer;
  readonly fx: FxProvider;
  /** Told why a card had no usable rate, for the log (ADR 0008, 2.4). Never request content. */
  readonly onFxUnavailable?: (reason: FxUnavailableReason) => void;
  /** Counts Claude spend and pauses sandbox checks (ADR 0015). None: always ask. */
  readonly meter?: ClaudeMeter;
  /** A sandbox's daily intent limit (ADR 0015, rule 14). None: no limit. */
  readonly dailyLimit?: DailyLimit;
}

/** Read outside any transaction, so it may be over by one or two (ADR 0015, B5). */
export interface DailyLimit {
  /** The limit if this workspace has made its intents for the UTC day, else null. */
  reached(workspaceId: WorkspaceId, dayStart: Instant): Promise<number | null>;
}

const DAY_MS = 86_400_000;

/** Midnight UTC of the instant's day (ADR 0015, B2). */
export const utcDayStart = (now: Instant): Instant => instant(Math.floor(now / DAY_MS) * DAY_MS);

/** The first instant of the instant's UTC month (ADR 0015, B2). */
export function utcMonthStart(now: Instant): Instant {
  const d = new Date(now);
  return instant(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), 1));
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

export function submitSpendIntent(deps: SubmitDeps) {
  const { store, clock, checker, hasher, timer, fx, onFxUnavailable, meter, dailyLimit } = deps;
  return async (cmd: SubmitCommand): Promise<SubmitResult> => {
    const workspaceId = cmd.agent.workspaceId;
    const agentId = cmd.agent.agentId;

    // Step 0: no transaction, no lock. Only cards are paid in dollars.
    const rate = cmd.rail === "card" ? await askRate(fx, timer) : NOT_QUOTED;
    const limit =
      dailyLimit === undefined
        ? null
        : await dailyLimit.reached(workspaceId, utcDayStart(clock.now()));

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
          // Its own rate was never kept: a person decides, with a fresh quote then.
          const intent = await finishEvaluation(tx, agent, existing, timedOut(), NOT_QUOTED, now);
          return { done: { kind: "replayed", intent } };
        }
        return {
          done: {
            kind: existing.status === "evaluating" ? "evaluating" : "replayed",
            intent: existing,
          },
        };
      }

      if (limit !== null) return { done: { kind: "daily_limit", limit } };

      const amount = Money.of(cmd.amountMinor, cmd.currency);
      const over = overPerPaymentLimit(cmd.key?.limitPerPaymentMinor ?? null, amount, rate, now);
      if (over !== null) return { done: { kind: "key_limit", window: "payment", ...over } };
      const perDay = cmd.key?.limitPerDayMinor ?? null;
      if (cmd.key !== undefined && perDay !== null) {
        const spent = await tx.keySpendSince(cmd.key.keyId, lagosDayStart(now));
        const overDay = overPerDayLimit(perDay, spent, amount, rate, now);
        if (overDay !== null) return { done: { kind: "key_limit", window: "day", ...overDay } };
      }

      const request = toSpendRequest(cmd, amount);
      const given = authorityIn(cmd, request);
      const authority = authorityOf(given);
      const ahead = authorisedAhead(authority);
      const { mandate, payee, hard } = await judge(tx, agent, request, now, null, authority);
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
        apiKeyId: cmd.key?.keyId ?? null,
        preparedBy: cmd.preparedBy ?? null,
        ...given,
      };

      // A hard block is final: Claude is not asked (A1).
      if (hard.outcome === "block" || mandate === null) {
        const fxStep = fxFor(request, "block", rate, now);
        const decision = await lastWord(
          tx,
          agent,
          mergeDecision(hard, SKIPPED_INTENT_CHECK, skippedAnomalies(), fxStep.check),
          mandate?.id ?? null,
          request,
          now,
          ahead,
        );
        const intent = await tx.record({
          ...base,
          path: decisionPath(decision.outcome),
          decision,
          quote: null,
        });
        return { done: { kind: "created", intent } };
      }

      const hash = questionHash(hasher, mandate, request, cmd.task, cmd.reason);
      const cached = await tx.findCachedIntentCheck(hash, instant(now - INTENT_CACHE_TTL_MS));
      if (cached !== null) {
        const check: IntentCheck = { result: cached.verdict, ...cached, cached: true };
        const anomaly = await anomaliesFor(tx, request, now, null, authority);
        const fxStep = fxFor(request, hard.outcome, rate, now);
        if (fxStep.unavailable !== null) onFxUnavailable?.(fxStep.unavailable);
        const decision = await lastWord(
          tx,
          agent,
          mergeDecision(hard, check, anomaly, fxStep.check, ahead),
          mandate.id,
          request,
          now,
          ahead,
        );
        const intent = await tx.record({
          ...base,
          path: decisionPath(decision.outcome),
          decision,
          quote: quoteToStore(decision.outcome, fxStep.quote, now),
        });
        return { done: { kind: "created", intent } };
      }

      const intent = await tx.record({
        ...base,
        path: ["submitted", "evaluating"],
        decision: null,
        quote: null,
      });
      return { intent, question: questionFor(mandate, payee, request, cmd.task, cmd.reason), hash };
    });
    if (first.done !== undefined) return first.done;

    // Step 2: no transaction, no lock.
    const check = await askMetered(meter, workspaceId, clock, async () => {
      const seen: { usage: ClaudeUsage | null } = { usage: null };
      const answer = await askChecker(checker, timer, first.question, (u) => {
        seen.usage = u;
      });
      return { answer, usage: seen.usage };
    });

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
      return finishEvaluation(tx, agent, current, check, rate, now, onFxUnavailable);
    });
    return { kind: "created", intent };
  };
}

const timedOut = (): IntentCheck => failedIntentCheck("timeout", null);

/**
 * Ask Claude unless the meter says this sandbox's checks are paused, and
 * count what the call used. A meter that fails to answer or to record never
 * stops the payment flow: not knowing means ask (the hard rules still apply,
 * and a failed check is review anyway).
 */
async function askMetered(
  meter: ClaudeMeter | undefined,
  workspaceId: WorkspaceId,
  clock: Clock,
  ask: () => Promise<{ answer: IntentCheck; usage: ClaudeUsage | null }>,
): Promise<IntentCheck> {
  if (meter === undefined) return (await ask()).answer;
  const allowed = await meter.allowed(workspaceId, utcMonthStart(clock.now())).catch(() => true);
  if (!allowed) return failedIntentCheck("paused", null);
  const { answer, usage } = await ask();
  if (usage !== null) {
    await meter.record(workspaceId, usage, isIntentVerdict(answer.result)).catch(() => undefined);
  }
  return answer;
}

/** What the command says a person authorised, checked, as it is stored with the payment. */
function authorityIn(
  { authorised }: SubmitCommand,
  request: SpendRequest,
): Required<Pick<NewIntent, "standingApproval" | "ownerPass" | "payeeConfirmedBy">> {
  if (authorised === undefined) {
    return { standingApproval: null, ownerPass: null, payeeConfirmedBy: null };
  }
  const { payTo, upToMinor, ownerPass = null, payeeConfirmedBy = null } = authorised;
  const same =
    request.rail === "card"
      ? payTo.merchant !== undefined && normaliseMerchant(payTo.merchant) === request.merchant
      : payTo.payeeId === request.payeeId;
  if (!same) {
    throw new InvalidSubmitCommandError("this payment is not to whom a person authorised");
  }
  if (upToMinor < 0n) throw new InvalidSubmitCommandError("an authorised amount is not below zero");
  if (ownerPass?.rules.length === 0) {
    throw new InvalidSubmitCommandError("an owner's yes names a limit");
  }
  return {
    standingApproval: Money.of(upToMinor, request.amount.currency),
    ownerPass,
    payeeConfirmedBy,
  };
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

/**
 * The hard rules for a payment as if it were asked for at `at`, with nothing
 * written (unit 61): a repeating payment's check three days before its date,
 * and again while a held date waits. Usage is read as it stands now. A
 * request the engine can't judge comes back as one blocked check.
 */
export function previewSpend(deps: Pick<SubmitDeps, "store">) {
  return async (
    cmd: SubmitCommand,
    at: Instant,
  ): Promise<readonly { rule: string; outcome: string; code: string | null }[]> =>
    deps.store.inWorkspace(cmd.agent.workspaceId, async (tx) => {
      const agent = await tx.lockAgent(cmd.agent.agentId);
      if (agent === null) return [{ rule: "agent_active", outcome: "block", code: "agent_paused" }];
      const amount = Money.of(cmd.amountMinor, cmd.currency);
      const request = toSpendRequest(cmd, amount);
      const authority = authorityOf(authorityIn(cmd, request));
      const { hard } = await judge(tx, agent, request, at, null, authority);
      return hard.checks.map((c) => ({ rule: c.rule, outcome: c.outcome, code: c.code }));
    });
}
