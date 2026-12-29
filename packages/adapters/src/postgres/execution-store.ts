/**
 * ExecutionStore and RailHealthStore over Postgres (ADR 0009, 2.9).
 *
 * Same conventions as the intent store: each workspace transaction first
 * sets app.workspace_id, so RLS shows one workspace; money leaves the
 * database as text and becomes bigint here; times travel as epoch
 * milliseconds. Lists and objects go in as one JSON parameter typed
 * `$n::text::jsonb`: typed plain jsonb, postgres.js would encode the JSON
 * text a second time and store a JSON string (the intent store's lesson).
 */
import { randomUUID } from "node:crypto";
import type {
  ExecIntent,
  ExecTransaction,
  ExecutionStore,
  Job,
  RecordedAuthorisation,
  SettlementKind,
  StoredSettlement,
  StoredWebhook,
  NewCard,
  PayoutTarget,
  ProviderCounts,
  RailHealthStore,
  StoredAttempt,
  StoredCard,
} from "@ase/application";
import {
  CLOSED,
  IntentId,
  MandateId,
  Money,
  PayeeId,
  WorkspaceId,
  instant,
  isIntentStatus,
  isRail,
  isRailEventKind,
  type AuthorisationAnswer,
  type BreakerState,
  type CardKind,
  type CardStatus,
  type Currency,
  type DeclineReason,
  type Instant,
  type Posting,
  type ProviderId,
} from "@ase/domain";
import { LOCK_TIMEOUT_MS, STATEMENT_TIMEOUT_MS } from "./intent-store";
import type { Database, Sql } from "./sql";

const ms = (column: string) => `floor(extract(epoch from ${column}) * 1000)::bigint::text`;
const at = (param: string) => `(timestamptz 'epoch' + ${param}::bigint * interval '1 millisecond')`;
const toInstant = (text: string): Instant => instant(Number(text));

interface IntentRow {
  id: string;
  workspace_id: string;
  mandate_id: string | null;
  rail: string;
  status: string;
  amount_minor: string;
  currency: Currency;
  merchant: string | null;
  payee_id: string | null;
  task: string;
  sell_minor: string | null;
  buy_minor: string | null;
  rate_micro: string | null;
}

function toIntent(r: IntentRow): ExecIntent {
  if (!isRail(r.rail) || !isIntentStatus(r.status)) {
    throw new Error(`spend intent ${r.id} has an unknown rail or status`);
  }
  return {
    id: IntentId(r.id),
    workspaceId: WorkspaceId(r.workspace_id),
    mandateId: r.mandate_id === null ? null : MandateId(r.mandate_id),
    rail: r.rail,
    status: r.status,
    amount: Money.of(BigInt(r.amount_minor), r.currency),
    merchant: r.merchant,
    payeeId: r.payee_id === null ? null : PayeeId(r.payee_id),
    task: r.task,
    lockedQuote:
      r.sell_minor === null || r.buy_minor === null || r.rate_micro === null
        ? null
        : {
            sell: Money.of(BigInt(r.sell_minor), "NGN"),
            buy: Money.of(BigInt(r.buy_minor), "USD"),
            rateMicro: BigInt(r.rate_micro),
          },
  };
}

interface AttemptRow {
  attempt_no: number;
  provider_id: string;
  idempotency_key: string;
  status: StoredAttempt["status"];
  provider_ref: string | null;
  created_at: string;
}

const toAttempt = (r: AttemptRow): StoredAttempt => ({
  attemptNo: r.attempt_no,
  providerId: r.provider_id as ProviderId,
  idempotencyKey: r.idempotency_key,
  status: r.status,
  providerRef: r.provider_ref,
  createdAt: toInstant(r.created_at),
});

interface CardRow {
  id: string;
  intent_id: string;
  mandate_id: string;
  issuer_id: string;
  issuer_card_ref: string;
  last4: string;
  kind: CardKind;
  merchant: string;
  limit_minor: string;
  status: CardStatus;
  expires_at: string;
}

const CARD_COLUMNS = `id, intent_id, mandate_id, issuer_id, issuer_card_ref, last4, kind, merchant,
  limit_minor::text as limit_minor, status, ${ms("expires_at")} as expires_at`;

const toCard = (r: CardRow): StoredCard => ({
  id: r.id,
  intentId: IntentId(r.intent_id),
  mandateId: MandateId(r.mandate_id),
  issuerId: r.issuer_id as ProviderId,
  cardRef: r.issuer_card_ref,
  last4: r.last4,
  kind: r.kind,
  merchant: r.merchant,
  limitMinor: BigInt(r.limit_minor),
  status: r.status,
  expiresAt: toInstant(r.expires_at),
});

const DECLINE_REASONS: readonly DeclineReason[] = [
  "card_not_active",
  "card_expired",
  "wrong_merchant",
  "over_limit",
  "bad_amount",
  "already_used",
  "mandate_revoked",
  "recurring_not_supported",
];

/** A stored answer read back; an unknown reason reads as the strictest plain decline. */
function toAnswer(outcome: string, reason: string | null): AuthorisationAnswer {
  if (outcome === "approve") return { outcome: "approve" };
  const known = DECLINE_REASONS.find((r) => r === reason);
  return { outcome: "decline", reason: known ?? "card_not_active" };
}

interface WebhookRow {
  id: string;
  provider_id: string;
  rail: string;
  state: StoredWebhook["state"];
  event_key: string;
  kind: string | null;
  reference: string | null;
  card_ref: string | null;
  amount_minor: string | null;
  currency: Currency | null;
}

function toWebhook(r: WebhookRow): StoredWebhook {
  if (!isRail(r.rail)) throw new Error(`webhook ${r.id} has an unknown rail`);
  const event =
    r.kind !== null && isRailEventKind(r.kind)
      ? {
          eventKey: r.event_key,
          kind: r.kind,
          reference: r.reference,
          cardRef: r.card_ref,
          amount:
            r.amount_minor === null || r.currency === null
              ? null
              : Money.of(BigInt(r.amount_minor), r.currency),
        }
      : null;
  return {
    id: r.id,
    providerId: r.provider_id as ProviderId,
    rail: r.rail,
    state: r.state,
    event,
  };
}

/** Exported so a workspace transaction can post to the same ledger, one way. */
export function executionTransaction(sql: Sql, workspaceId: string): ExecTransaction {
  const one = async <T extends object>(text: string, params: readonly unknown[] = []) =>
    (await sql.query<T>(text, params))[0];

  async function postAs(posting: Posting, txnId: string): Promise<void> {
    const legs = JSON.stringify(
      posting.map((l) => ({
        kind: l.kind,
        currency: l.amount.currency,
        amount: l.amount.minor.toString(),
      })),
    );
    // Accounts are made on first use; the unique index keeps one of each.
    await sql.query(
      `insert into public.ledger_accounts (workspace_id, kind, currency)
       select distinct $1::uuid, l.kind, l.currency
       from jsonb_to_recordset($2::text::jsonb) as l (kind text, currency text, amount text)
       on conflict (workspace_id, kind, currency) do nothing`,
      [workspaceId, legs],
    );
    // One transaction id for every leg, made here: a volatile function in
    // the statement could be evaluated once per row. The balance trigger
    // then checks the legs sum to zero.
    const inserted = await sql.query(
      `insert into public.ledger_entries (workspace_id, txn_id, account_id, amount_minor, currency)
       select $1::uuid, $3::uuid, a.id, l.amount::bigint, l.currency
       from jsonb_to_recordset($2::text::jsonb) as l (kind text, currency text, amount text)
       join public.ledger_accounts a
         on a.workspace_id = $1::uuid and a.kind = l.kind and a.currency = l.currency
       returning 1`,
      [workspaceId, legs, txnId],
    );
    if (inserted.length !== posting.length) {
      throw new Error("a ledger posting lost a leg");
    }
  }

  return {
    async lockIntent(id) {
      // Only the intent row is locked; the quote join is read as it stands.
      const row = await one<IntentRow>(
        `select i.id, i.workspace_id, i.mandate_id, i.rail, i.status,
                i.amount_minor::text as amount_minor, i.currency, i.merchant, i.payee_id, i.task,
                q.sell_minor::text as sell_minor, q.buy_minor::text as buy_minor,
                q.rate_micro::text as rate_micro
         from public.spend_intents i
         left join public.fx_quotes q on q.intent_id = i.id and q.locked_at is not null
         where i.id = $1
         for update of i`,
        [id],
      );
      return row === undefined ? null : toIntent(row);
    },

    async lockWallet() {
      // NO KEY UPDATE: serialises funding, without also blocking every insert
      // whose foreign key points at the workspace row (those take KEY SHARE).
      await sql.query(`select 1 from public.workspaces where id = $1 for no key update`, [
        workspaceId,
      ]);
    },

    async balance(kind, currency) {
      const row = await one<{ total: string }>(
        `select coalesce(sum(e.amount_minor), 0)::text as total
         from public.ledger_entries e
         join public.ledger_accounts a on a.id = e.account_id
         where a.workspace_id = $1 and a.kind = $2 and a.currency = $3`,
        [workspaceId, kind, currency],
      );
      return BigInt(row?.total ?? "0");
    },

    async post(posting: Posting) {
      await postAs(posting, randomUUID());
    },

    async settle(settlement, posting) {
      // The row first: a conflict on any of its unique indexes (the second
      // wall) makes this a no-op, and then nothing is posted. The deferred
      // trigger checks at commit that the row has its ledger transaction.
      const txnId = randomUUID();
      const rows = await sql.query(
        `insert into public.settlement_events
           (workspace_id, intent_id, kind, issuer_id, provider_event_key, amount_minor, currency, txn_id)
         values ($1, $2, $3, $4, $5, $6::bigint, $7, $8)
         on conflict do nothing
         returning 1`,
        [
          workspaceId,
          settlement.intentId,
          settlement.kind,
          settlement.issuerId,
          settlement.providerEventKey,
          settlement.amount.minor.toString(),
          settlement.amount.currency,
          txnId,
        ],
      );
      if (rows.length !== 1) return false;
      await postAs(posting, txnId);
      return true;
    },

    async settlements(intentId) {
      const rows = await sql.query<{
        kind: SettlementKind;
        issuer_id: string | null;
        provider_event_key: string | null;
        amount_minor: string;
        currency: Currency;
      }>(
        `select kind, issuer_id, provider_event_key, amount_minor::text as amount_minor, currency
         from public.settlement_events where intent_id = $1 order by created_at, id`,
        [intentId],
      );
      return rows.map((r): StoredSettlement => ({
        intentId,
        kind: r.kind,
        issuerId: r.issuer_id as ProviderId | null,
        providerEventKey: r.provider_event_key,
        amount: Money.of(BigInt(r.amount_minor), r.currency),
      }));
    },

    async webhook(id) {
      const row = await one<WebhookRow>(
        `select id, provider_id, rail, state, event_key, kind, reference, card_ref,
                amount_minor::text as amount_minor, currency
         from public.webhook_events where id = $1`,
        [id],
      );
      return row === undefined ? null : toWebhook(row);
    },

    async finishWebhook(id) {
      const rows = await sql.query(
        `update public.webhook_events set state = 'applied'
         where id = $1 and state = 'queued' returning 1`,
        [id],
      );
      return rows.length === 1;
    },

    async cardsFor(intentId) {
      const rows = await sql.query<CardRow>(
        `select ${CARD_COLUMNS} from public.cards where intent_id = $1 order by created_at desc, id`,
        [intentId],
      );
      return rows.map(toCard);
    },

    async setStatus(id, from, to) {
      const rows = await sql.query(
        `update public.spend_intents set status = $3 where id = $1 and status = $2 returning 1`,
        [id, from, to],
      );
      return rows.length === 1;
    },

    async attempts(id) {
      const rows = await sql.query<AttemptRow>(
        `select attempt_no, provider_id, idempotency_key, status, provider_ref,
                ${ms("created_at")} as created_at
         from public.rail_attempts where intent_id = $1 order by attempt_no`,
        [id],
      );
      return rows.map(toAttempt);
    },

    async insertAttempt(id, rail, providerId, attemptNo, key, now) {
      await sql.query(
        `insert into public.rail_attempts
           (workspace_id, intent_id, rail, provider_id, attempt_no, idempotency_key, status, created_at)
         values ($1, $2, $3, $4, $5, $6, 'unknown', ${at("$7")})`,
        [workspaceId, id, rail, providerId, attemptNo, key, String(now)],
      );
    },

    async resolveAttempt(id, attemptNo, status, providerRef, error, latencyMs) {
      const rows = await sql.query(
        `update public.rail_attempts
         set status = $3, provider_ref = $4, error = $5, latency_ms = $6
         where intent_id = $1 and attempt_no = $2 and status = 'unknown'
         returning 1`,
        [id, attemptNo, status, providerRef, error, latencyMs],
      );
      return rows.length === 1;
    },

    async liveCard(id) {
      const row = await one<CardRow>(
        `select ${CARD_COLUMNS} from public.cards
         where intent_id = $1 and kind = 'single_use' and status = 'active'`,
        [id],
      );
      return row === undefined ? null : toCard(row);
    },

    async findCardByRef(issuerId, cardRef) {
      const row = await one<CardRow>(
        `select ${CARD_COLUMNS} from public.cards where issuer_id = $1 and issuer_card_ref = $2`,
        [issuerId, cardRef],
      );
      return row === undefined ? null : toCard(row);
    },

    async insertCard(card: NewCard) {
      // Only the one-live-card index may turn this into a no-op; any other
      // conflict (the same issuer reference twice) is an error.
      const rows = await sql.query(
        `insert into public.cards (workspace_id, intent_id, mandate_id, issuer_id, issuer_card_ref,
           last4, kind, merchant, limit_minor, status, expires_at)
         values ($1, $2, $3, $4, $5, $6, $7, $8, $9::bigint, $10, ${at("$11")})
         on conflict (intent_id) where kind = 'single_use' and status = 'active' do nothing
         returning 1`,
        [
          workspaceId,
          card.intentId,
          card.mandateId,
          card.issuerId,
          card.cardRef,
          card.last4,
          card.kind,
          card.merchant,
          card.limitMinor.toString(),
          card.status,
          String(card.expiresAt),
        ],
      );
      return rows.length === 1;
    },

    async setCardStatus(cardId, status) {
      await sql.query(`update public.cards set status = $2 where id = $1`, [cardId, status]);
    },

    async recordFailure(id, code, message) {
      await sql.query(
        `insert into public.intent_failures (workspace_id, intent_id, code, message)
         values ($1, $2, $3, $4)`,
        [workspaceId, id, code, message],
      );
    },

    async payoutTarget(payeeId) {
      // A payee the owner disabled since approval gets nothing. The status
      // stays 'cooling_off' after the wait is over (nothing moves it on), so
      // the rules go by active_from when they decide (isPayeeUsable). Asking
      // for 'active' here failed every approved payment to a saved payee.
      const row = await one<{
        kind: "bank_account" | "biller";
        bank_code: string | null;
        account_number: string | null;
        verified_name: string | null;
        biller_id: string | null;
        customer_ref: string | null;
      }>(
        `select kind, bank_code, account_number, verified_name, biller_id, customer_ref
         from public.payees where id = $1 and status <> 'disabled'`,
        [payeeId],
      );
      if (row === undefined) return null;
      if (row.kind === "bank_account") {
        if (row.bank_code === null || row.account_number === null || row.verified_name === null) {
          return null;
        }
        return {
          kind: "bank_account",
          bankCode: row.bank_code,
          accountNumber: row.account_number,
          accountName: row.verified_name,
        } satisfies PayoutTarget;
      }
      if (row.biller_id === null || row.customer_ref === null) return null;
      return { kind: "biller", billerId: row.biller_id, customerRef: row.customer_ref };
    },

    async enqueue(kind, payload, runAfter) {
      // The only unique index on outbox is one execute_intent per intent.
      await sql.query(
        `insert into public.outbox (workspace_id, kind, payload, run_after)
         values ($1, $2, $3::text::jsonb, ${at("$4")})
         on conflict do nothing`,
        [workspaceId, kind, JSON.stringify(payload), String(runAfter)],
      );
    },

    async finishJob(jobId, status) {
      await sql.query(`update public.outbox set status = $2 where id = $1 and status = 'pending'`, [
        jobId,
        status,
      ]);
    },

    async retryJob(jobId, runAfter) {
      await sql.query(
        `update public.outbox set run_after = ${at("$2")} where id = $1 and status = 'pending'`,
        [jobId, String(runAfter)],
      );
    },

    async approvedCharges(cardId) {
      const row = await one<{ n: number }>(
        `select count(*)::integer as n from public.card_authorisations
         where card_id = $1 and outcome = 'approve'`,
        [cardId],
      );
      return row?.n ?? 0;
    },

    async firstApproval(cardId) {
      const row = await one<{ at: string | null }>(
        `select ${ms("min(decided_at)")} as at from public.card_authorisations
         where card_id = $1 and outcome = 'approve'`,
        [cardId],
      );
      return row?.at == null ? null : toInstant(row.at);
    },

    async findAuthorisation(cardId, requestId): Promise<RecordedAuthorisation | null> {
      const row = await one<{ outcome: string; decline_reason: string | null }>(
        `select outcome, decline_reason from public.card_authorisations
         where card_id = $1 and issuer_request_id = $2`,
        [cardId, requestId],
      );
      return row === undefined ? null : toAnswer(row.outcome, row.decline_reason);
    },

    async mandateRevoked(mandateId) {
      // Revoked if this version, or any later version of the same rule set
      // (same agent, same currency), is revoked: stricter than one row, so it
      // can only decline more. The desk's naira set says nothing about cards.
      const row = await one<{ revoked: boolean }>(
        `select exists (
           select 1 from public.mandates m
           join public.mandates later
             on later.agent_id = m.agent_id and later.currency = m.currency
            and later.version >= m.version
           where m.id = $1 and later.revoked_at is not null
         ) as revoked`,
        [mandateId],
      );
      return row?.revoked ?? true;
    },

    async recordAuthorisation(card, charge, answer, now, requestId) {
      // A second answer to the same issuer request breaks the unique index:
      // the caller reads the first answer back and retries (authoriseRequest).
      await sql.query(
        `insert into public.card_authorisations
           (workspace_id, card_id, intent_id, amount_minor, currency, outcome, decided_at,
            issuer_request_id, decline_reason)
         values ($1, $2, $3, $4::bigint, $5, $6, ${at("$7")}, $8, $9)`,
        [
          workspaceId,
          card.id,
          card.intentId,
          charge.amountMinor.toString(),
          charge.currency,
          answer.outcome,
          String(now),
          requestId ?? null,
          answer.outcome === "decline" ? answer.reason : null,
        ],
      );
    },
  };
}

interface JobRow {
  id: string;
  workspace_id: string;
  kind: string;
  payload: Record<string, unknown>;
  attempts: number;
}

export function postgresExecutionStore(db: Database): ExecutionStore {
  return {
    inWorkspace<T>(workspaceId: WorkspaceId, fn: (tx: ExecTransaction) => Promise<T>) {
      return db.transaction(async (sql) => {
        await sql.query(
          `select set_config('app.workspace_id', $1, true),
                  set_config('lock_timeout', '${LOCK_TIMEOUT_MS}', true),
                  set_config('statement_timeout', '${STATEMENT_TIMEOUT_MS}', true)`,
          [workspaceId],
        );
        return fn(executionTransaction(sql, workspaceId));
      });
    },

    async claimJobs(limit, leaseMs, now) {
      const rows = await db.transaction((sql) =>
        sql.query<JobRow>(
          `select id, workspace_id, kind, payload, attempts
           from app.claim_jobs($1, $2, ${at("$3")})`,
          [limit, leaseMs, String(now)],
        ),
      );
      return rows.map((r): Job => ({
        id: r.id,
        workspaceId: WorkspaceId(r.workspace_id),
        kind: r.kind,
        payload: r.payload,
        attempts: r.attempts,
      }));
    },

    async recordWebhook(incoming) {
      const e = incoming.event;
      const row = (
        await db.transaction((sql) =>
          sql.query<{ id: string; is_new: boolean; workspace_id: string | null }>(
            `select id, is_new, workspace_id
             from app.record_webhook($1, $2, $3, $4, $5, $6, $7::bigint, $8, $9)`,
            [
              incoming.providerId,
              incoming.rail,
              e === null ? incoming.fallbackKey : e.eventKey,
              e === null ? null : e.kind,
              e === null ? null : e.reference,
              e === null ? null : e.cardRef,
              e?.amount == null ? null : e.amount.minor.toString(),
              e?.amount == null ? null : e.amount.currency,
              incoming.rawBody,
            ],
          ),
        )
      )[0];
      if (row === undefined) throw new Error("record_webhook returned no row");
      return {
        id: row.id,
        isNew: row.is_new,
        workspaceId: row.workspace_id === null ? null : WorkspaceId(row.workspace_id),
      };
    },

    async matchWebhooks(now) {
      const row = (
        await db.transaction((sql) =>
          sql.query<{ matched: number; unmatched: number }>(
            `select matched, unmatched from app.match_webhooks(${at("$1")})`,
            [String(now)],
          ),
        )
      )[0];
      return { matched: row?.matched ?? 0, unmatched: row?.unmatched ?? 0 };
    },

    async cardWorkspace(issuerId, cardRef) {
      const row = (
        await db.transaction((sql) =>
          sql.query<{ ws: string | null }>(
            `select app.rail_workspace($1, 'card', null, $2) as ws`,
            [issuerId, cardRef],
          ),
        )
      )[0];
      return row?.ws == null ? null : WorkspaceId(row.ws);
    },
  };
}

// --- Provider health ---------------------------------------------------------

/** A stored instant, or null. Returns a typed value rather than narrowing, which every compiler setup accepts. */
function asInstant(v: unknown): Instant | null {
  return typeof v === "number" && Number.isSafeInteger(v) ? (v as Instant) : null;
}

/** A stored breaker, checked on the way in. Anything odd reads as closed: the call still runs through every other guard. */
export function parseBreaker(value: unknown): BreakerState {
  const v = (typeof value === "string" ? JSON.parse(value) : value) as Record<string, unknown>;
  if (v === null || typeof v !== "object") return CLOSED;
  switch (v["kind"]) {
    case "closed": {
      const raw = v["failures"];
      if (!Array.isArray(raw)) return CLOSED;
      const failures: Instant[] = [];
      for (const item of raw as unknown[]) {
        const at = asInstant(item);
        if (at === null) return CLOSED;
        failures.push(at);
      }
      return { kind: "closed", failures };
    }
    case "open": {
      const until = asInstant(v["until"]);
      return until === null ? CLOSED : { kind: "open", until };
    }
    case "half_open": {
      if (v["trialAt"] === null) return { kind: "half_open", trialAt: null };
      const trialAt = asInstant(v["trialAt"]);
      return trialAt === null ? CLOSED : { kind: "half_open", trialAt };
    }
    default:
      return CLOSED;
  }
}

export function postgresRailHealth(db: Database): RailHealthStore {
  const list = (ids: readonly ProviderId[]) => JSON.stringify(ids);
  const ARRAY = `(select coalesce(array_agg(x), '{}') from jsonb_array_elements_text($1::text::jsonb) x)`;
  return {
    async stats(providerIds, window) {
      const rows = await db.transaction((sql) =>
        sql.query<{
          provider_id: string;
          succeeded: number;
          failed: number;
          unknown: number;
          p95_ms: number | null;
        }>(`select * from app.provider_stats(${ARRAY}, $2)`, [list(providerIds), window]),
      );
      return rows.map((r): ProviderCounts => ({
        providerId: r.provider_id as ProviderId,
        succeeded: r.succeeded,
        failed: r.failed,
        unknown: r.unknown,
        p95LatencyMs: r.p95_ms,
      }));
    },

    async breakers(providerIds) {
      const rows = await db.transaction((sql) =>
        sql.query<{ provider_id: string; state: unknown }>(
          `select provider_id, state from app.breaker_states(${ARRAY})`,
          [list(providerIds)],
        ),
      );
      return new Map(rows.map((r) => [r.provider_id as ProviderId, parseBreaker(r.state)]));
    },

    updateBreaker(providerId, fn) {
      return db.transaction(async (sql) => {
        const row = (
          await sql.query<{ state: unknown }>(`select app.breaker_lock($1) as state`, [providerId])
        )[0];
        const { next, result } = fn(parseBreaker(row?.state));
        await sql.query(`select app.breaker_save($1, $2::text::jsonb)`, [
          providerId,
          JSON.stringify(next),
        ]);
        return result;
      });
    },
  };
}
