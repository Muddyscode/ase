// Pure domain: entities, value objects and invariants. No I/O, no internal imports.
export { assertNever } from "./assert-never";
export { DomainError } from "./errors";

export {
  SUPPORTED_CURRENCIES,
  UnsupportedCurrencyError,
  assertCurrency,
  isCurrency,
  minorUnitExponent,
  type Currency,
} from "./money/currency";
export {
  AmountOutOfRangeError,
  CurrencyMismatchError,
  InvalidAllocationError,
  InvalidAmountError,
  MAX_MINOR,
  MIN_MINOR,
  Money,
} from "./money/money";
export {
  InvalidDecimalError,
  MAX_DECIMAL_LENGTH,
  parseDecimal,
  toDecimalString,
} from "./money/decimal";

export { AccountId, TransactionId, WorkspaceId } from "./ledger/ids";
export {
  AccountCurrencyMismatchError,
  AlreadyReversedError,
  CannotReverseReversalError,
  DuplicateAccountError,
  DuplicateTransactionError,
  InvalidAccountKindError,
  TransactionTooSmallError,
  UnbalancedTransactionError,
  UnknownAccountError,
  UnknownTransactionError,
  WorkspaceMismatchError,
  ZeroEntryError,
} from "./ledger/errors";
export {
  ACCOUNT_KINDS,
  Ledger,
  assertBalanced,
  isAccountKind,
  sumByCurrency,
  type Account,
  type AccountKind,
  type Entry,
  type NewTransaction,
  type Transaction,
} from "./ledger/ledger";

export {
  InvalidInstantError,
  LAGOS_OFFSET_MS,
  MINUTES_PER_DAY,
  instant,
  isInstant,
  lagosMidnight,
  lagosParts,
  type Instant,
  type LagosParts,
  type Weekday,
} from "./time/instant";
export {
  InvalidTimeWindowError,
  PERIODS,
  isPeriod,
  isWithinWindow,
  periodWindow,
  timeWindow,
  type Period,
  type PeriodWindow,
  type TimeWindow,
} from "./time/period";

export { AgentId, MandateId } from "./mandate/ids";
export {
  MAX_MERCHANTS,
  MAX_MERCHANT_LENGTH,
  isPlainDomain,
  merchantAllowed,
  normaliseMerchant,
  type MerchantRule,
} from "./mandate/merchant";
export {
  InvalidMandateError,
  MAX_PURPOSE_LENGTH,
  MAX_REQUESTS_PER_HOUR,
  createMandate,
  isMandateActive,
  reviseMandate,
  revokeMandate,
  type Mandate,
  type MandateChanges,
} from "./mandate/mandate";

export { OUTCOMES, atLeastAsStrict, strictest, type Outcome } from "./policy/outcome";
export {
  HARD_RULES,
  InvalidPolicyInputError,
  InvalidSpendRequestError,
  evaluateHardRules,
  type AgentState,
  type CheckCode,
  type CheckDetails,
  type CheckOutcome,
  type CheckResult,
  type HardRule,
  type HardRuleDecision,
  type HardRuleInput,
  type SpendRequest,
  type Usage,
} from "./policy/hard-rules";

export {
  DEFAULT_COOLING_OFF_MINUTES,
  InvalidPayeeError,
  MAX_COOLING_OFF_MINUTES,
  MIN_COOLING_OFF_MINUTES,
  PAYEE_KINDS,
  PAYEE_KIND_FOR_RAIL,
  PAYEE_STATUSES,
  PayeeId,
  RAILS,
  createPayee,
  isPayeeUsable,
  isRail,
  maskAccountNumber,
  payeeActiveFrom,
  type BankAccountPayee,
  type BillerPayee,
  type Payee,
  type PayeeKind,
  type PayeeStatus,
  type Rail,
} from "./payee/payee";
export {
  RAIL_CURRENCY,
  savedPayeeAllowed,
  validatePayeeRules,
  type PayeeRules,
  type SavedPayeeRule,
} from "./payee/rules";

export {
  COMMITTED_STATUSES,
  FINAL_STATUSES,
  INTENT_STATUSES,
  INTENT_TRANSITIONS,
  IntentId,
  KEY_DAY_STATUSES,
  canTransition,
  decisionPath,
  isIntentStatus,
  statusForOutcome,
  type IntentStatus,
} from "./intent/intent";

export {
  INTENT_RESULTS,
  INTENT_VERDICTS,
  MAX_INTENT_REASON_LENGTH,
  SKIPPED_INTENT_CHECK,
  failedIntentCheck,
  intentMatchCheck,
  intentOutcome,
  isIntentVerdict,
  type IntentCheck,
  type IntentCheckCode,
  type IntentMatchCheck,
  type IntentResult,
  type IntentVerdict,
} from "./policy/intent-check";
export {
  ANOMALY_CHECKS,
  DUPLICATE_WINDOW_MINUTES,
  MEDIAN_MULTIPLE,
  MEDIAN_SAMPLE_SIZE,
  MIN_PAYMENTS_FOR_MEDIAN,
  evaluateAnomalies,
  skippedAnomalies,
  twiceMedianMinor,
  type AnomalyCheck,
  type AnomalyCheckName,
  type AnomalyCode,
  type AnomalyInput,
  type AnomalyResult,
} from "./policy/anomaly";
export {
  BPS_PER_WHOLE,
  InvalidFxInputError,
  MAX_RATE_AGE_MS,
  MAX_RATE_MICRO,
  MAX_SOURCE_LENGTH,
  QUOTE_TTL_MS,
  RATE_DIVISOR,
  RATE_SCALE,
  assertToleranceBps,
  isQuoteExpired,
  lockQuote,
  quoteFor,
  rateDecimal,
  rateMovedBeyond,
  rateProblem,
  sellMinorFor,
  type FxQuote,
  type FxRate,
  type LockResult,
  type RateProblem,
} from "./fx/fx";
export {
  fxOutcome,
  fxRateCheck,
  type FxCheckCode,
  type FxCheckInput,
  type FxRateCheck,
  type FxUnavailableReason,
} from "./policy/fx-check";
export {
  DECISION_CHECKS,
  mergeDecision,
  withFxCheck,
  type Decision,
  type DecisionCheck,
  type DecisionCheckName,
} from "./policy/merge";
export {
  withPause,
  workspacePausedCheck,
  type PauseState,
  type WorkspacePausedCheck,
} from "./policy/pause-check";
export {
  HEADROOM_FULL_MULTIPLE,
  InvalidProviderIdError,
  LATENCY_CEILING_MS,
  ProviderId,
  RANK_WEIGHTS,
  STATS_WINDOW,
  p95,
  rankProviders,
  type ProviderStats,
  type RankedProvider,
} from "./rails/routing";
export {
  BREAKER_FAILURES,
  BREAKER_OPEN_MS,
  BREAKER_TRIAL_TIMEOUT_MS,
  BREAKER_WINDOW_MS,
  CLOSED,
  isBreakerOpen,
  recordCall,
  requestCall,
  type BreakerState,
  type CallOutcome,
  type Permission,
} from "./rails/breaker";
export {
  authoriseCharge,
  type AuthorisationAnswer,
  type AuthorisationContext,
  type CardForAuthorisation,
  type CardKind,
  type CardStatus,
  type ChargeRequest,
  type DeclineReason,
} from "./rails/card-authorisation";
export {
  UnbalancedPostingError,
  assertPostingBalanced,
  cardIssuedPosting,
  holdPosting,
  payoutPosting,
  releasePosting,
  topUpPosting,
  type Posting,
  type PostingLeg,
} from "./rails/funding";
export {
  PAYOUT_FEE_RESERVE,
  PAYOUT_FEE_RESERVE_MINOR,
  RAIL_EVENT_KINDS,
  capturePosting,
  feePosting,
  isRailEventKind,
  nairaForCents,
  payoutReversedPosting,
  refundNaira,
  refundPosting,
  voidPosting,
  type CardQuote,
  type RailEvent,
  type RailEventKind,
} from "./rails/settlement";
export {
  NotCanonicalError,
  canonicalJson,
  parseCanonical,
  type CanonicalValue,
} from "./receipt/canonical";
export {
  RECEIPT_HASH_PREFIX,
  RECEIPT_SCHEMA,
  RECEIPT_STATUSES,
  entryCanonical,
  factsValue,
  isReceiptStatus,
  maskTail,
  planEntry,
  receiptHashInput,
  verifyChain,
  verifyIntentEntries,
  type ChainCrypto,
  type ChainFailureCode,
  type ChainResult,
  type EntryHeader,
  type EntryPlan,
  type PriorEntry,
  type ReceiptFacts,
  type ReceiptKind,
  type ReceiptPayeeFacts,
  type SealedEntry,
} from "./receipt/receipt";
export {
  DEFAULT_SINGLE_APPROVER_MAX_MINOR,
  InvalidLadderError,
  MAX_BANK_CHANGE_HOLD_HOURS,
  MIN_BANK_CHANGE_HOLD_HOURS,
  NIGHT_ENDS,
  NIGHT_STARTS,
  isTimeZone,
  ladderSettings,
  type ApprovalLadder,
  type LadderSettings,
} from "./policy/ladder";
export {
  FRESH_SIGN_IN_ABOVE_MINOR,
  FRESH_SIGN_IN_WINDOW_MS,
  checkAnswer,
  nextStep,
  stepsNeeded,
  type AnswerCheck,
  type AnswerRefusal,
  type Answerer,
  type ApprovalAnswer,
  type GivenAnswer,
  type HeldPayment,
  type NextStep,
} from "./policy/approval";
