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
  fxRateCheck,
  lockQuote,
  quoteFor,
  rateProblem,
  instant,
  isIntentVerdict,
  mergeDecision,
  periodWindow,
  skippedAnomalies,
  statusForOutcome,
  withPause,
  withPersonRules,
  type AgentState,
  type AnomalyResult,
  type FxQuote,
  type FxRate,
  type FxRateCheck,
  type FxUnavailableReason,
  type Decision,
  type HardRuleDecision,
  type Instant,
  type MandateId,
  type IntentCheck,
  type IntentId,
  type Mandate,
  type Outcome,
  type Payee,
  type SpendRequest,
  type OwnerPass,
} from "@ase/domain";
import type {
  FxProvider,
  ClaudeUsage,
  IntentChecker,
  IntentQuestion,
  IntentTransaction,
  KeyHasher,
  PaymentTarget,
  StoredIntent,
  Timer,
  LockedAgent,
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
/** How long the FX provider has (ADR 0008, 2.4), and the same small grace. */
export const FX_RATE_DEADLINE_MS = 500;
export const FX_RATE_GRACE_MS = 100;

/** What asking the FX provider gave: a rate to check, or why there is none. */
export type RateAnswer =
  | { readonly rate: FxRate; readonly unavailable?: undefined }
  | { readonly rate?: undefined; readonly unavailable: "timeout" | "error" | "not_quoted" };

/** Used when no one asked: a stuck intent finished on read (ADR 0008). */
export const NOT_QUOTED: RateAnswer = Object.freeze({ unavailable: "not_quoted" as const });

/** Ask for a rate, cut off at the deadline. A throw is `error`; late is `timeout`. */
export async function askRate(fx: FxProvider, timer: Timer): Promise<RateAnswer> {
  const wait = timer.after(FX_RATE_DEADLINE_MS + FX_RATE_GRACE_MS);
  try {
    return await Promise.race<RateAnswer>([
      fx.rate(FX_RATE_DEADLINE_MS).then(
        (rate) => ({ rate }),
        () => ({ unavailable: "error" }),
      ),
      wait.elapsed.then(() => ({ unavailable: "timeout" })),
    ]);
  } finally {
    wait.cancel();
  }
}

export interface FxStep {
  readonly check: FxRateCheck;
  /** Unlocked; null when nothing is to be quoted. */
  readonly quote: FxQuote | null;
  /** Why there is no rate, when there is none; for the log. */
  readonly unavailable: FxUnavailableReason | null;
}

/** The fx_rate check, and the quote to store with the decision (ADR 0008, 2.5, 2.6). */
export function fxFor(
  request: SpendRequest,
  hardOutcome: Outcome,
  answer: RateAnswer,
  now: Instant,
): FxStep {
  if (request.rail !== "card") {
    return { check: fxRateCheck({ kind: "not_needed" }), quote: null, unavailable: null };
  }
  if (hardOutcome === "block") {
    return { check: fxRateCheck({ kind: "skipped" }), quote: null, unavailable: null };
  }
  if (answer.rate === undefined) return noRate(answer.unavailable);
  const problem = rateProblem(answer.rate, now);
  if (problem !== null) return noRate(problem);
  let quote: FxQuote;
  try {
    quote = quoteFor(request.amount, answer.rate, now);
  } catch {
    // The naira cost would not fit in bigint: no usable quote, so a person decides.
    return noRate("out_of_range");
  }
  return { check: fxRateCheck({ kind: "quoted", quote }), quote, unavailable: null };
}

const noRate = (reason: FxUnavailableReason): FxStep => ({
  check: fxRateCheck({ kind: "unavailable", reason }),
  quote: null,
  unavailable: reason,
});

/** Locked on approval, kept unlocked for review, dropped on block (ADR 0008, 2.5). */
export function quoteToStore(
  outcome: Outcome,
  quote: FxQuote | null,
  now: Instant,
): FxQuote | null {
  if (quote === null || outcome === "block") return null;
  if (outcome === "review") return quote;
  const locked = lockQuote(quote, now);
  // Written and locked in the same instant, so this cannot expire; a bug if it does.
  if (locked.kind !== "locked") throw new Error(`a new quote could not be locked: ${locked.kind}`);
  return locked.quote;
}

export interface Judged {
  readonly mandate: Mandate | null;
  readonly payee: Payee | null;
  readonly hard: HardRuleDecision;
}

/** What a person authorised before this payment was made. */
export interface Authority {
  /** The most they approved for it (0043); null when nobody authorised it ahead of time. */
  readonly standing: Money | null;
  readonly ownerPass: OwnerPass | null;
  /** They confirmed the bank's name for the payee at set-up (unit 68, rule 2). */
  readonly payeeConfirmed: boolean;
}

export const NO_AUTHORITY: Authority = Object.freeze({
  standing: null,
  ownerPass: null,
  payeeConfirmed: false,
});

export const authorityOf = (
  p: Pick<StoredIntent, "standingApproval" | "ownerPass" | "payeeConfirmedBy">,
): Authority => ({
  standing: p.standingApproval ?? null,
  ownerPass: p.ownerPass ?? null,
  payeeConfirmed: (p.payeeConfirmedBy ?? null) !== null,
});

/**
 * What a set-up yes covers besides the amount (unit 68, rules 1 and 4): a
 * Claude check that can't answer, and the first payment to the payee. Today
 * only a repeating payment has one. If another kind of payment gets a
 * standing approval and should be treated differently, decide it here.
 */
export const authorisedAhead = (authority: Authority): boolean => authority.standing !== null;

/** Read what the hard rules need, fresh, and run them. */
export async function judge(
  tx: IntentTransaction,
  agent: AgentState,
  request: SpendRequest,
  now: Instant,
  excluding: IntentId | null,
  authority: Authority = NO_AUTHORITY,
): Promise<Judged> {
  // One rule set per currency: a naira payment is judged by the naira rules.
  const mandate = await tx.mandateInForce(agent.id, now, request.amount.currency);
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
    standingApproval: authority.standing,
    ownerPass: authority.ownerPass,
    payeeConfirmed: authority.payeeConfirmed,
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
  authority: Authority = NO_AUTHORITY,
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
    approvedAtSetup: authorisedAhead(authority),
    amountAllowed: authority.ownerPass?.rules.includes("approval_threshold") === true,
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
  onUsage?: (usage: ClaudeUsage) => void,
): Promise<IntentCheck> {
  const wait = timer.after(INTENT_CHECK_DEADLINE_MS + INTENT_CHECK_GRACE_MS);
  try {
    return await Promise.race([
      checker
        .check(question, INTENT_CHECK_DEADLINE_MS, onUsage)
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
  agent: LockedAgent,
  intent: StoredIntent,
  check: IntentCheck,
  rate: RateAnswer,
  now: Instant,
  onFxUnavailable?: (reason: FxUnavailableReason) => void,
): Promise<StoredIntent> {
  const request = requestOf(intent);
  const authority = authorityOf(intent);
  const ahead = authorisedAhead(authority);
  const { mandate, hard } = await judge(tx, agent, request, now, intent.id, authority);
  // The purpose Claude judged belongs to the mandate in force when it was
  // asked. If a new version took over meanwhile, its answer is about an old
  // purpose: a person decides, even on a payment authorised ahead of time.
  const sameMandate = mandate !== null && mandate.id === intent.mandateId;
  const asked = sameMandate ? check : failedIntentCheck("error", check.model);
  const anomaly =
    hard.outcome === "block"
      ? skippedAnomalies()
      : await anomaliesFor(tx, request, now, intent.id, authority);
  const fx = fxFor(request, hard.outcome, rate, now);
  if (fx.unavailable !== null && fx.unavailable !== "not_quoted") onFxUnavailable?.(fx.unavailable);
  const decision = await lastWord(
    tx,
    agent,
    mergeDecision(hard, asked, anomaly, fx.check, ahead && sameMandate),
    mandate?.id ?? null,
    request,
    now,
    ahead,
  );
  return tx.finishEvaluation(
    intent,
    statusForOutcome(decision.outcome),
    decision,
    quoteToStore(decision.outcome, fx.quote, now),
  );
}

/**
 * What applies after the thirteen checks, read at the decision's own clock:
 * the payments that always need a person (ADR 0016 rule 13), then a pause in
 * force now (rule 21). Both can only make a decision stricter.
 *
 * A payment authorised ahead of time already had its person: the set-up yes
 * covers a first payment to its payee (unit 68, rule 4). Night and changed
 * bank details still wait.
 *
 * A pause stops agents, not people: a payment a person prepared on the desk
 * is not held by it, and still goes to a person by the ladder (ADR 0018, 7,
 * assumption 2).
 */
export async function lastWord(
  tx: IntentTransaction,
  agent: LockedAgent,
  merged: Decision,
  mandateId: MandateId | null,
  request: SpendRequest,
  now: Instant,
  ahead = false,
): Promise<Decision> {
  const payeeId = request.rail === "card" ? null : request.payeeId;
  const facts = await tx.personRuleFacts(mandateId, payeeId);
  const ruled = withPersonRules(merged, ahead ? { ...facts, payeeHasSettled: null } : facts, now);
  return agent.desk ? ruled : withPause(ruled, await tx.pauseState(now));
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
