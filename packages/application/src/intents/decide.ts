/**
 * The steps SubmitSpendIntent and GetSpendIntent share (ADR 0007, 2.1).
 * Every function here runs inside a transaction that already holds the
 * agent's row lock.
 */
import {
  DUPLICATE_WINDOW_MINUTES,
  INTENT_RESULTS,
  MAX_INTENT_REASON_LENGTH,
  MEDIAN_SAMPLE_SIZE,
  Money,
  evaluateAnomalies,
  evaluateHardRules,
  failedIntentCheck,
  instant,
  isIntentVerdict,
  mergeDecision,
  periodWindow,
  skippedAnomalies,
  statusForOutcome,
  type AgentState,
  type AnomalyResult,
  type HardRuleDecision,
  type Instant,
  type IntentCheck,
  type IntentId,
  type Mandate,
  type Payee,
  type SpendRequest,
} from "@ase/domain";
import type {
  IntentChecker,
  IntentQuestion,
  IntentTransaction,
  KeyHasher,
  PaymentTarget,
  StoredIntent,
  Timer,
} from "../ports";

const HOUR_MS = 3_600_000;
const MINUTE_MS = 60_000;

/** How long Claude has (ADR 0007, 2.4). */
export const INTENT_CHECK_DEADLINE_MS = 1_500;
/** A little extra before the use case gives up on a checker that ignores its deadline. */
export const INTENT_CHECK_GRACE_MS = 250;
/** An `evaluating` intent older than this is finished as a timeout when read (A7). */
export const STUCK_EVALUATION_MS = 10_000;
/** "Same question, same answer" for this long (blueprint caching table). */
export const INTENT_CACHE_TTL_MS = 24 * HOUR_MS;

export interface Judged {
  readonly mandate: Mandate | null;
  readonly payee: Payee | null;
  readonly hard: HardRuleDecision;
}

/** Read what the hard rules need, fresh, and run them. */
export async function judge(
  tx: IntentTransaction,
  agent: AgentState,
  request: SpendRequest,
  now: Instant,
  excluding: IntentId | null,
): Promise<Judged> {
  const mandate = await tx.mandateInForce(agent.id, now);
  const payee = request.rail === "card" ? null : await tx.findPayee(request.payeeId);
  const requestsInLastHour = await tx.countRequestsSince(
    agent.id,
    instant(now - HOUR_MS),
    excluding ?? undefined,
  );
  const periodSpent =
    mandate === null
      ? Money.zero(request.amount.currency)
      : await tx.committedSpend(agent.id, mandate.currency, periodWindow(mandate.period, now));
  const hard = evaluateHardRules({
    request,
    agent,
    mandate,
    payee,
    usage: { periodSpent, requestsInLastHour },
    now,
  });
  return { mandate, payee, hard };
}

export const targetOf = (request: SpendRequest): PaymentTarget =>
  request.rail === "card" ? { merchant: request.merchant } : { payeeId: request.payeeId };

export async function anomaliesFor(
  tx: IntentTransaction,
  request: SpendRequest,
  now: Instant,
  excluding: IntentId | null,
): Promise<AnomalyResult> {
  const history = await tx.paymentHistory(
    request.agentId,
    targetOf(request),
    request.amount,
    instant(now - DUPLICATE_WINDOW_MINUTES * MINUTE_MS),
    MEDIAN_SAMPLE_SIZE,
    excluding,
  );
  return evaluateAnomalies({
    amount: request.amount,
    priorAmounts: history.priorAmounts,
    duplicatesInWindow: history.duplicatesInWindow,
  });
}

/** Trim, lower-case and collapse spaces, so trivial rewording hits the cache. */
const normalise = (text: string): string => text.trim().toLowerCase().replace(/\s+/g, " ");

/** The cache key (ADR 0007, 2.5). The amount is left out on purpose. */
export function questionHash(
  hasher: KeyHasher,
  mandate: Mandate,
  request: SpendRequest,
  task: string,
  reason: string,
): string {
  const target = request.rail === "card" ? request.merchant : request.payeeId;
  return hasher.sha256Hex(
    JSON.stringify([
      mandate.id,
      mandate.version,
      request.rail,
      target,
      normalise(task),
      normalise(reason),
    ]),
  );
}

export function questionFor(
  mandate: Mandate,
  payee: Payee | null,
  request: SpendRequest,
  task: string,
  reason: string,
): IntentQuestion {
  return {
    purpose: mandate.purpose,
    rail: request.rail,
    amount: request.amount,
    merchant: request.rail === "card" ? request.merchant : null,
    payee:
      payee === null
        ? null
        : {
            kind: payee.kind,
            tags: payee.tags,
            billerId: payee.kind === "biller" ? payee.billerId : null,
          },
    task,
    reason,
  };
}

/**
 * Ask the checker, and never trust it to behave: a throw is `error`, a late
 * answer is `timeout`, and anything malformed is `invalid`. Each is review.
 */
export async function askChecker(
  checker: IntentChecker,
  timer: Timer,
  question: IntentQuestion,
): Promise<IntentCheck> {
  const wait = timer.after(INTENT_CHECK_DEADLINE_MS + INTENT_CHECK_GRACE_MS);
  try {
    return await Promise.race([
      checker
        .check(question, INTENT_CHECK_DEADLINE_MS)
        .then(sanitise, () => failedIntentCheck("error", null)),
      wait.elapsed.then(() => failedIntentCheck("timeout", null)),
    ]);
  } finally {
    wait.cancel();
  }
}

const LONE_SURROGATE = /\p{Cs}/u;

/**
 * Text Postgres will store: no control characters but tab and newlines (jsonb
 * refuses NUL), no lone surrogates (jsonb refuses those too), and a length
 * counted in code points, as char_length counts them. Found in review: a
 * reason with NUL was a 500 and left the intent stuck in evaluating.
 */
export function isStorableText(text: string, max: number): boolean {
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    if ((c < 0x20 || c === 0x7f) && c !== 0x09 && c !== 0x0a && c !== 0x0d) return false;
  }
  return !LONE_SURROGATE.test(text) && [...text].length <= max;
}

const MAX_MODEL_LENGTH = 100;

function sanitise(answer: IntentCheck): IntentCheck {
  const model =
    typeof answer.model === "string" &&
    answer.model.length > 0 &&
    isStorableText(answer.model, MAX_MODEL_LENGTH)
      ? answer.model
      : null;
  if (
    !(INTENT_RESULTS as readonly unknown[]).includes(answer.result) ||
    answer.result === "skipped"
  ) {
    return failedIntentCheck("invalid", model);
  }
  if (!isIntentVerdict(answer.result)) return failedIntentCheck(answer.result, model);
  if (
    typeof answer.reason !== "string" ||
    !isStorableText(answer.reason, MAX_INTENT_REASON_LENGTH) ||
    model === null
  ) {
    return failedIntentCheck("invalid", model);
  }
  // Only the checker's own fresh answers come through here.
  return { result: answer.result, reason: answer.reason, model, cached: false };
}

/**
 * Transaction 2 (and the lazy finish): run the hard rules again with fresh
 * numbers, the anomaly checks, merge, and write the one decision.
 */
export async function finishEvaluation(
  tx: IntentTransaction,
  agent: AgentState,
  intent: StoredIntent,
  check: IntentCheck,
  now: Instant,
): Promise<StoredIntent> {
  const request = requestOf(intent);
  const { mandate, hard } = await judge(tx, agent, request, now, intent.id);
  // The purpose Claude judged belongs to the mandate in force when it was
  // asked. If a new version took over meanwhile, its answer is about an old
  // purpose: a person decides.
  const asked =
    mandate !== null && mandate.id === intent.mandateId
      ? check
      : failedIntentCheck("error", check.model);
  const anomaly =
    hard.outcome === "block" ? skippedAnomalies() : await anomaliesFor(tx, request, now, intent.id);
  const decision = mergeDecision(hard, asked, anomaly);
  return tx.finishEvaluation(intent, statusForOutcome(decision.outcome), decision);
}

/** A stored intent back into the request the rules judge. */
export function requestOf(intent: StoredIntent): SpendRequest {
  if (intent.rail === "card") {
    if (intent.merchant === null) throw new Error(`card intent ${intent.id} has no merchant`);
    return {
      agentId: intent.agentId,
      amount: intent.amount,
      rail: "card",
      merchant: intent.merchant,
    };
  }
  if (intent.payeeId === null) throw new Error(`intent ${intent.id} has no payee`);
  return {
    agentId: intent.agentId,
    amount: intent.amount,
    rail: intent.rail,
    payeeId: intent.payeeId,
  };
}

export const isStuck = (intent: StoredIntent, now: Instant): boolean =>
  intent.status === "evaluating" && now - intent.createdAt > STUCK_EVALUATION_MS;
