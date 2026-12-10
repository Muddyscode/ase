/**
 * Rail ports (ADR 0004 section 2.5, ADR 0009). Card issuers, transfer
 * providers and billers are reached only through these.
 *
 * Every result has three states. "unknown" means we cannot tell whether the
 * provider acted, and is never treated as "failed".
 */
import type {
  AuthorisationAnswer,
  BreakerState,
  CardKind,
  CardQuote,
  CardStatus,
  ChargeRequest,
  Instant,
  IntentId,
  IntentStatus,
  MandateId,
  Money,
  PayeeId,
  Posting,
  ProviderId,
  Rail,
  RailEvent,
  WorkspaceId,
} from "@ase/domain";

/** What a provider says about its own capacity. */
export interface ProviderHealth {
  /** Money it can still move, in the currency's minor units; null if it does not say. */
  readonly headroomMinor: bigint | null;
}

/** Sent to an issuer with each new card; a real issuer stores it as metadata. */
export interface CardMetadata {
  readonly workspaceId: WorkspaceId;
  readonly intentId: IntentId;
}

export interface CreateCardRequest {
  readonly metadata: CardMetadata;
  readonly merchant: string;
  /** USD, the intent's amount. */
  readonly limit: Money;
  readonly kind: "single_use";
  readonly expiresAt: Instant;
}

export type CardResult =
  | {
      readonly status: "issued";
      readonly cardRef: string;
      /** Never the full number (CLAUDE.md). */
      readonly last4: string;
      readonly expiresAt: Instant;
    }
  | { readonly status: "failed"; readonly retryable: boolean; readonly reason: string }
  | { readonly status: "unknown" };

/**
 * A provider's webhooks (ADR 0010, 2.3). `verify` checks the signature on
 * the raw bytes, before anything is parsed; `parse` reads a verified body,
 * or returns null if it cannot, and never guesses.
 */
export interface WebhookReceiver {
  verify(rawBody: string, headers: Readonly<Record<string, string>>): boolean;
  parse(rawBody: string): RailEvent | null;
  /**
   * Issuers only: read a signed "may this charge go through?" request in the
   * issuer's own format; null if it cannot be read (the answer is a decline).
   */
  parseAuthorisation?(rawBody: string): {
    readonly requestId: string;
    readonly cardRef: string;
    readonly charge: ChargeRequest;
  } | null;
}

/**
 * Full card details, from the issuer, for one request on the way to a
 * merchant's registered checkout. Never stored, logged or returned to an
 * agent (ADR 0012, 2.2).
 */
export interface CardDetails {
  readonly number: string;
  readonly expMonth: number;
  readonly expYear: number;
  readonly cvc: string;
}

export interface IssuerAdapter {
  readonly id: ProviderId;
  readonly webhooks?: WebhookReceiver;
  /** The same key must return the same card, never a second one. */
  createCard(
    req: CreateCardRequest,
    idempotencyKey: string,
    deadlineMs: number,
  ): Promise<CardResult>;
  /** "Did that work?": the card created with this key, if any (ADR 0009, A3). */
  findCard(idempotencyKey: string, deadlineMs: number): Promise<CardResult>;
  freezeCard(cardRef: string): Promise<void>;
  closeCard(cardRef: string): Promise<void>;
  getHealth(): Promise<ProviderHealth>;
  /**
   * The card's details for one request to a merchant's registered checkout
   * (ADR 0012, Q1 b); null if the card is not active. Optional: an issuer
   * that cannot hand them over has no agent checkout.
   */
  revealCard?(cardRef: string, deadlineMs: number): Promise<CardDetails | null>;
}

/** Where a payout goes. Only ever a payee an owner saved (CLAUDE.md). */
export type PayoutTarget =
  | {
      readonly kind: "bank_account";
      readonly bankCode: string;
      readonly accountNumber: string;
      readonly accountName: string;
    }
  | { readonly kind: "biller"; readonly billerId: string; readonly customerRef: string };

export interface PayoutRequest {
  /** Our reference; equal to the attempt's idempotency key. */
  readonly reference: string;
  /** NGN. */
  readonly amount: Money;
  readonly narration: string;
  readonly target: PayoutTarget;
}

export type PayoutResult =
  | {
      readonly status: "succeeded";
      readonly providerRef: string | null;
      /** The provider's fee, if it says; posted from the reserve (ADR 0010, 2.6). */
      readonly fee?: Money;
    }
  /** It succeeded, and later came back (ADR 0010, 2.6). From a status query only. */
  | {
      readonly status: "reversed";
      readonly providerRef: string | null;
      readonly fee?: Money;
    }
  /** Certain that no money left. */
  | { readonly status: "failed"; readonly retryable: boolean; readonly reason: string }
  | { readonly status: "unknown" };

export interface ResolvedAccount {
  readonly accountName: string;
}

export interface TransferAdapter {
  readonly id: ProviderId;
  readonly webhooks?: WebhookReceiver;
  resolveAccount(bankCode: string, accountNumber: string): Promise<ResolvedAccount | null>;
  sendTransfer(
    req: PayoutRequest,
    idempotencyKey: string,
    deadlineMs: number,
  ): Promise<PayoutResult>;
  /** Re-query by our reference, after a timeout. */
  getTransfer(reference: string, deadlineMs: number): Promise<PayoutResult>;
  getHealth(): Promise<ProviderHealth>;
}

export interface ResolvedCustomer {
  readonly customerName: string;
}

export interface BillAdapter {
  readonly id: ProviderId;
  readonly webhooks?: WebhookReceiver;
  validateCustomer(billerId: string, customerRef: string): Promise<ResolvedCustomer | null>;
  payBill(req: PayoutRequest, idempotencyKey: string, deadlineMs: number): Promise<PayoutResult>;
  getBill(reference: string, deadlineMs: number): Promise<PayoutResult>;
  getHealth(): Promise<ProviderHealth>;
}

/** The providers the worker may use, per rail. */
export interface Rails {
  readonly issuers: readonly IssuerAdapter[];
  readonly transfers: readonly TransferAdapter[];
  readonly billers: readonly BillAdapter[];
}

// --- Storage -------------------------------------------------------------

/** An intent as execution sees it. */
export interface ExecIntent {
  readonly id: IntentId;
  readonly workspaceId: WorkspaceId;
  readonly mandateId: MandateId | null;
  readonly rail: Rail;
  readonly status: IntentStatus;
  readonly amount: Money;
  readonly merchant: string | null;
  readonly payeeId: PayeeId | null;
  readonly task: string;
  /** Card intents: the locked quote's naira, dollars and rate; null if none is locked. */
  readonly lockedQuote: CardQuote | null;
}

export type AttemptStatus = "succeeded" | "failed" | "unknown";

export interface StoredAttempt {
  readonly attemptNo: number;
  readonly providerId: ProviderId;
  readonly idempotencyKey: string;
  readonly status: AttemptStatus;
  readonly providerRef: string | null;
  readonly createdAt: Instant;
}

export interface StoredCard {
  readonly id: string;
  readonly intentId: IntentId;
  readonly mandateId: MandateId;
  readonly issuerId: ProviderId;
  readonly cardRef: string;
  readonly last4: string;
  readonly kind: CardKind;
  readonly merchant: string;
  readonly limitMinor: bigint;
  readonly status: CardStatus;
  readonly expiresAt: Instant;
}

export type NewCard = Omit<StoredCard, "id">;

export type JobKind =
  | "execute_intent"
  | "confirm_payout"
  | "sweep_card_attempt"
  | "close_card"
  | "freeze_card"
  | "apply_webhook"
  | "sweep_card";

/** One effect on money, recorded once (ADR 0010, 2.4). */
export type SettlementKind =
  | "card_capture"
  | "card_void"
  | "card_refund"
  | "payout_settled"
  | "payout_failed"
  | "payout_fee"
  | "payout_reversed";

export interface NewSettlement {
  readonly intentId: IntentId;
  readonly kind: SettlementKind;
  /** Card captures and refunds: the issuer and its event key. */
  readonly issuerId: ProviderId | null;
  readonly providerEventKey: string | null;
  readonly amount: Money;
}

export type StoredSettlement = NewSettlement;

/** A stored webhook, as the worker reads it. */
export interface StoredWebhook {
  readonly id: string;
  readonly providerId: ProviderId;
  readonly rail: Rail;
  readonly state: "queued" | "applied" | "unmatched" | "unreadable";
  readonly event: RailEvent | null;
}

/** A verified webhook to store (ADR 0010, 2.3). */
export interface IncomingWebhook {
  readonly providerId: ProviderId;
  readonly rail: Rail;
  /** The event, or null for a signed body we could not read. */
  readonly event: RailEvent | null;
  /** Used when the event is unreadable: a hash of the body. */
  readonly fallbackKey: string;
  readonly rawBody: string;
  readonly receivedAt: Instant;
}

export interface RecordedWebhook {
  readonly id: string;
  /** False for a replay: nothing was stored and nothing queued. */
  readonly isNew: boolean;
  readonly workspaceId: WorkspaceId | null;
}

/** A recorded authorisation, as a replayed request reads it back. */
export type RecordedAuthorisation = AuthorisationAnswer;

export interface Job {
  readonly id: string;
  readonly workspaceId: WorkspaceId;
  readonly kind: string;
  readonly payload: Readonly<Record<string, unknown>>;
  /** How many times it has been claimed, this time included. */
  readonly attempts: number;
}

/** Everything execution reads and writes in one workspace transaction. */
export interface ExecTransaction {
  /** Lock the intent row until commit; null if not in this workspace. */
  lockIntent(id: IntentId): Promise<ExecIntent | null>;
  /** Serialise funding in this workspace (the workspace row lock, ADR 0009 2.4). */
  lockWallet(): Promise<void>;
  /** Sum of entries on this workspace's account of `kind` in `currency`. */
  balance(kind: "wallet" | "hold", currency: "NGN" | "USD"): Promise<bigint>;
  /** One balanced ledger transaction. Accounts are created on first use. */
  post(posting: Posting): Promise<void>;
  /**
   * Record one effect on money with its posting, in this transaction. False,
   * and nothing posted, if this effect is already recorded (the second wall).
   */
  settle(settlement: NewSettlement, posting: Posting): Promise<boolean>;
  settlements(intentId: IntentId): Promise<readonly StoredSettlement[]>;
  /** A stored webhook in this workspace. */
  webhook(id: string): Promise<StoredWebhook | null>;
  /** queued -> applied; false if it was already final (the first wall, against a job run again). */
  finishWebhook(id: string): Promise<boolean>;
  /** Every card stored for an intent, newest first. */
  cardsFor(intentId: IntentId): Promise<readonly StoredCard[]>;
  /** Move the intent; false if it was not in `from`. */
  setStatus(id: IntentId, from: IntentStatus, to: IntentStatus): Promise<boolean>;
  attempts(id: IntentId): Promise<readonly StoredAttempt[]>;
  insertAttempt(
    id: IntentId,
    rail: Rail,
    providerId: ProviderId,
    attemptNo: number,
    idempotencyKey: string,
    at: Instant,
  ): Promise<void>;
  /** Resolve an `unknown` attempt once; false if it was already final. */
  resolveAttempt(
    id: IntentId,
    attemptNo: number,
    status: "succeeded" | "failed",
    providerRef: string | null,
    error: string | null,
    latencyMs: number | null,
  ): Promise<boolean>;
  liveCard(id: IntentId): Promise<StoredCard | null>;
  findCardByRef(issuerId: ProviderId, cardRef: string): Promise<StoredCard | null>;
  /** false if the intent already has a live single-use card. */
  insertCard(card: NewCard): Promise<boolean>;
  setCardStatus(cardId: string, status: CardStatus): Promise<void>;
  recordFailure(id: IntentId, code: string, message: string): Promise<void>;
  /** Transfers and bills: the saved payee, as the provider needs it. */
  payoutTarget(payeeId: PayeeId): Promise<PayoutTarget | null>;
  enqueue(kind: JobKind, payload: Record<string, unknown>, runAfter: Instant): Promise<void>;
  finishJob(jobId: string, status: "done" | "dead"): Promise<void>;
  retryJob(jobId: string, runAfter: Instant): Promise<void>;
  /** Card authorisation. */
  approvedCharges(cardId: string): Promise<number>;
  /** When this card's first charge was approved; null if none was. */
  firstApproval(cardId: string): Promise<Instant | null>;
  /** The answer already given to this issuer request, if any. */
  findAuthorisation(cardId: string, requestId: string): Promise<RecordedAuthorisation | null>;
  mandateRevoked(mandateId: MandateId): Promise<boolean>;
  recordAuthorisation(
    card: StoredCard,
    charge: ChargeRequest,
    answer: AuthorisationAnswer,
    at: Instant,
    requestId?: string,
  ): Promise<void>;
}

export interface ExecutionStore {
  inWorkspace<T>(workspaceId: WorkspaceId, fn: (tx: ExecTransaction) => Promise<T>): Promise<T>;
  /** Due jobs across every workspace, leased (app.claim_jobs). */
  claimJobs(limit: number, leaseMs: number, now: Instant): Promise<readonly Job[]>;
  /** Store a verified webhook once; queue its work only the first time (app.record_webhook). */
  recordWebhook(incoming: IncomingWebhook): Promise<RecordedWebhook>;
  /** Match webhooks that arrived before their payment was stored; give up after an hour. */
  matchWebhooks(now: Instant): Promise<{ readonly matched: number; readonly unmatched: number }>;
  /** The workspace a card reference belongs to (app.rail_workspace); null if none. */
  cardWorkspace(issuerId: ProviderId, cardRef: string): Promise<WorkspaceId | null>;
}

/** Global provider health: statistics and breakers (ADR 0009, 2.6). */
export interface ProviderCounts {
  readonly providerId: ProviderId;
  readonly succeeded: number;
  readonly failed: number;
  readonly unknown: number;
  readonly p95LatencyMs: number | null;
}

export interface RailHealthStore {
  stats(providerIds: readonly ProviderId[], window: number): Promise<readonly ProviderCounts[]>;
  breakers(providerIds: readonly ProviderId[]): Promise<ReadonlyMap<ProviderId, BreakerState>>;
  /** Read, change and save one breaker under a lock, in its own transaction. */
  updateBreaker<T>(
    providerId: ProviderId,
    fn: (state: BreakerState) => { readonly next: BreakerState; readonly result: T },
  ): Promise<T>;
}
