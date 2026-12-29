/**
 * IntentStore over Postgres (ADR 0006, 2.5). Every transaction first sets
 * app.workspace_id, so RLS shows it one workspace; if that line were ever
 * missing, every query would see nothing (ADR 0005, 2.6).
 *
 * Conventions, so postgres.js and PGlite read the same values:
 *   - money and counts leave the database as text and become bigint here;
 *   - times leave as epoch milliseconds (text) and enter the same way.
 */
import type {
  AgentViewStore,
  AgentViewTransaction,
  ApprovalStore,
  ApprovalTransaction,
  CachedIntentCheck,
  FxStore,
  FxTransaction,
  IntentStore,
  IntentTransaction,
  NewIntent,
  StoredDecision,
  StoredIntent,
  StoredQuote,
} from "@ase/application";
import {
  AgentId,
  COMMITTED_STATUSES,
  IntentId,
  KEY_DAY_STATUSES,
  MandateId,
  Money,
  PayeeId,
  WorkspaceId,
  createMandate,
  createPayee,
  instant,
  isIntentStatus,
  isPassableLimit,
  isRail,
  timeWindow,
  type Currency,
  type DecisionCheck,
  type FxQuote,
  type Instant,
  type Mandate,
  type Outcome,
  type Payee,
  type PayeeRules,
  type Period,
  type TimeWindow,
} from "@ase/domain";
import type { Database, Sql } from "./sql";

/** An epoch-milliseconds text column, as SQL. */
export const ms = (column: string) => `floor(extract(epoch from ${column}) * 1000)::bigint::text`;
/** A parameter of epoch milliseconds, as a timestamptz. */
export const at = (param: string) =>
  `(timestamptz 'epoch' + ${param}::bigint * interval '1 millisecond')`;

/** Milliseconds. Well under Vercel's function limit. */
export const LOCK_TIMEOUT_MS = 3_000;
export const STATEMENT_TIMEOUT_MS = 5_000;

export const toInstant = (text: string): Instant => instant(Number(text));

// ---------------------------------------------------------------------------

export interface MandateRow {
  id: string;
  workspace_id: string;
  agent_id: string;
  version: number;
  purpose: string;
  currency: Currency;
  period: Period;
  budget_minor: string;
  single_cap_minor: string;
  approval_threshold_minor: string;
  payee_rules: PayeeRules;
  max_requests_per_hour: number;
  time_window: TimeWindow | null;
  active_from: string;
  revoked_at: string | null;
}

/** Rows are checked again by the domain on the way in: a bad row fails loudly. */
export function toMandate(r: MandateRow): Mandate {
  return createMandate({
    id: MandateId(r.id),
    workspaceId: WorkspaceId(r.workspace_id),
    agentId: AgentId(r.agent_id),
    version: r.version,
    purpose: r.purpose,
    currency: r.currency,
    period: r.period,
    periodBudget: Money.of(BigInt(r.budget_minor), r.currency),
    singlePaymentCap: Money.of(BigInt(r.single_cap_minor), r.currency),
    approvalThreshold: Money.of(BigInt(r.approval_threshold_minor), r.currency),
    payees: r.payee_rules,
    maxRequestsPerHour: r.max_requests_per_hour,
    timeWindow: r.time_window === null ? null : timeWindow(r.time_window),
    activeFrom: toInstant(r.active_from),
    revokedAt: r.revoked_at === null ? null : toInstant(r.revoked_at),
  });
}

interface PayeeRow {
  id: string;
  workspace_id: string;
  kind: "bank_account" | "biller";
  label: string;
  tags: string[];
  bank_code: string | null;
  account_number: string | null;
  verified_name: string | null;
  biller_id: string | null;
  customer_ref: string | null;
  status: Payee["status"];
  active_from: string;
  created_at: string;
}

function toPayee(r: PayeeRow): Payee {
  const base = {
    id: PayeeId(r.id),
    workspaceId: WorkspaceId(r.workspace_id),
    label: r.label,
    tags: r.tags,
    status: r.status,
    activeFrom: toInstant(r.active_from),
    createdAt: toInstant(r.created_at),
  };
  return r.kind === "bank_account"
    ? createPayee({
        ...base,
        kind: "bank_account",
        bankCode: r.bank_code ?? "",
        accountNumber: r.account_number ?? "",
        verifiedName: r.verified_name ?? "",
      })
    : createPayee({
        ...base,
        kind: "biller",
        billerId: r.biller_id ?? "",
        customerRef: r.customer_ref ?? "",
      });
}

export interface IntentRow {
  id: string;
  agent_id: string;
  mandate_id: string | null;
  idempotency_key: string;
  request_hash: string;
  rail: string;
  amount_minor: string;
  currency: Currency;
  merchant: string | null;
  payee_id: string | null;
  task: string;
  reason: string;
  status: string;
  created_at: string;
  outcome: Outcome | null;
  checks: DecisionCheck[] | null;
  q_id: string | null;
  q_rate_micro: string | null;
  q_sell_minor: string | null;
  q_buy_minor: string | null;
  q_source: string | null;
  q_rate_as_of: string | null;
  q_created_at: string | null;
  q_expires_at: string | null;
  q_locked_at: string | null;
  /** Read by SELECT_INTENT only (0043); other readers leave it out. */
  standing_approval_minor?: string | null;
  /** Read by SELECT_INTENT only (0048). */
  owner_pass_limits?: string[] | null;
  owner_pass_by?: string | null;
  /** Read by SELECT_INTENT only (unit 68). */
  payee_confirmed_by?: string | null;
}

interface QuoteRow {
  id: string;
  rate_micro: string;
  sell_minor: string;
  buy_minor: string;
  source: string;
  rate_as_of: string;
  created_at: string;
  expires_at: string;
  locked_at: string | null;
}

function toQuote(r: QuoteRow): StoredQuote {
  return {
    id: r.id,
    rateMicro: BigInt(r.rate_micro),
    sell: Money.of(BigInt(r.sell_minor), "NGN"),
    buy: Money.of(BigInt(r.buy_minor), "USD"),
    source: r.source,
    rateAsOf: toInstant(r.rate_as_of),
    quotedAt: toInstant(r.created_at),
    expiresAt: toInstant(r.expires_at),
    lockedAt: r.locked_at === null ? null : toInstant(r.locked_at),
  };
}

/** The columns of a quote, as QuoteRow reads them, for table alias `q`. */
const QUOTE_COLUMNS = (prefix: string) => `
  q.id as ${prefix}id, q.rate_micro::text as ${prefix}rate_micro,
  q.sell_minor::text as ${prefix}sell_minor, q.buy_minor::text as ${prefix}buy_minor,
  q.source as ${prefix}source, ${ms("q.rate_as_of")} as ${prefix}rate_as_of,
  ${ms("q.created_at")} as ${prefix}created_at, ${ms("q.expires_at")} as ${prefix}expires_at,
  case when q.locked_at is null then null else ${ms("q.locked_at")} end as ${prefix}locked_at`;

export function toIntent(r: IntentRow): StoredIntent {
  if (!isRail(r.rail) || !isIntentStatus(r.status)) {
    throw new Error(`spend_intents row ${r.id} has an unknown rail or status`);
  }
  return {
    id: IntentId(r.id),
    agentId: AgentId(r.agent_id),
    mandateId: r.mandate_id === null ? null : MandateId(r.mandate_id),
    idempotencyKey: r.idempotency_key,
    requestHash: r.request_hash,
    rail: r.rail,
    amount: Money.of(BigInt(r.amount_minor), r.currency),
    merchant: r.merchant,
    payeeId: r.payee_id === null ? null : PayeeId(r.payee_id),
    task: r.task,
    reason: r.reason,
    status: r.status,
    // No decision yet only while evaluating (ADR 0007, 2.6).
    decision:
      r.outcome === null || r.checks === null ? null : { outcome: r.outcome, checks: r.checks },
    fx:
      r.q_id === null
        ? null
        : toQuote({
            id: r.q_id,
            rate_micro: r.q_rate_micro ?? "",
            sell_minor: r.q_sell_minor ?? "",
            buy_minor: r.q_buy_minor ?? "",
            source: r.q_source ?? "",
            rate_as_of: r.q_rate_as_of ?? "",
            created_at: r.q_created_at ?? "",
            expires_at: r.q_expires_at ?? "",
            locked_at: r.q_locked_at,
          }),
    createdAt: toInstant(r.created_at),
    standingApproval:
      r.standing_approval_minor === undefined || r.standing_approval_minor === null
        ? null
        : Money.of(BigInt(r.standing_approval_minor), r.currency),
    ownerPass:
      r.owner_pass_limits === undefined ||
      r.owner_pass_limits === null ||
      r.owner_pass_by === undefined ||
      r.owner_pass_by === null
        ? null
        : { rules: r.owner_pass_limits.filter(isPassableLimit), by: r.owner_pass_by },
    payeeConfirmedBy: r.payee_confirmed_by ?? null,
  };
}

/** An intent with its latest decision, and its locked quote or else its newest (ADR 0008, 2.9). */
export const SELECT_INTENT = `
  select i.id, i.agent_id, i.mandate_id, i.idempotency_key, i.request_hash, i.rail,
         i.amount_minor::text as amount_minor, i.currency, i.merchant,
         coalesce(i.payee_id, i.unknown_payee_id) as payee_id,
         i.task, i.reason, i.status, ${ms("i.created_at")} as created_at,
         i.standing_approval_minor::text as standing_approval_minor,
         i.owner_pass_limits, i.owner_pass_by::text as owner_pass_by,
         i.payee_confirmed_by::text as payee_confirmed_by,
         d.outcome, d.checks, ${QUOTE_COLUMNS("q_")}
  from public.spend_intents i
  left join lateral (
    select outcome, checks from public.decisions
    where intent_id = i.id order by decided_at desc, id desc limit 1
  ) d on true
  left join lateral (
    select * from public.fx_quotes
    where intent_id = i.id
    order by (locked_at is not null) desc, created_at desc, id desc limit 1
  ) q on true`;

/** Committed or waiting for a person: what a duplicate looks like (ADR 0007, 2.3). */
const DUPLICATE_STATUSES = [...COMMITTED_STATUSES, "awaiting_approval"].join(",");

async function writeDecision(
  sql: Sql,
  workspaceId: string,
  intentId: string,
  decision: StoredDecision,
): Promise<void> {
  await sql.query(
    `insert into public.decisions (workspace_id, intent_id, outcome, checks, decided_by)
     -- Sent as text and parsed here: postgres.js would serialise a string
     -- bound to a jsonb parameter a second time, storing a JSON string
     -- instead of an array. PGlite does not, so only real Postgres caught it.
     values ($1, $2, $3, $4::text::jsonb, 'engine')`,
    [workspaceId, intentId, decision.outcome, JSON.stringify(decision.checks)],
  );
}

/** One quote, written as the domain made it; the database checks it again (0012). */
async function insertQuote(
  sql: Sql,
  workspaceId: string,
  intentId: string,
  quote: FxQuote,
): Promise<StoredQuote> {
  const rows = await sql.query<{ id: string }>(
    `insert into public.fx_quotes
       (workspace_id, intent_id, rate_micro, sell_minor, buy_minor, source, rate_as_of,
        created_at, expires_at, locked_at)
     values ($1, $2, $3::bigint, $4::bigint, $5::bigint, $6, ${at("$7")}, ${at("$8")},
             ${at("$9")}, case when $10::text is null then null else ${at("$10")} end)
     returning id`,
    [
      workspaceId,
      intentId,
      quote.rateMicro.toString(),
      quote.sell.minor.toString(),
      quote.buy.minor.toString(),
      quote.source,
      String(quote.rateAsOf),
      String(quote.quotedAt),
      String(quote.expiresAt),
      quote.lockedAt === null ? null : String(quote.lockedAt),
    ],
  );
  const row = rows[0];
  if (row === undefined) throw new Error("insert returned no row");
  return { ...quote, id: row.id };
}

// ---------------------------------------------------------------------------

export type AllTransactions = IntentTransaction &
  FxTransaction &
  AgentViewTransaction &
  ApprovalTransaction;

export function intentTransaction(sql: Sql, workspaceId: string): AllTransactions {
  return {
    async lockAgent(agentId) {
      const rows = await sql.query<{ id: string; status: "active" | "paused"; is_desk: boolean }>(
        "select id, status, is_desk from public.agents where id = $1 for update",
        [agentId],
      );
      const row = rows[0];
      return row === undefined
        ? null
        : { id: AgentId(row.id), status: row.status, desk: row.is_desk };
    },

    async pauseState(now) {
      // The pause in force at the decision's own clock (0020, rule 21).
      const rows = await sql.query<{ paused: boolean; paused_until: string | null }>(
        `select paused, case when paused_until is null then null else ${ms("paused_until")} end as paused_until
         from app.pause_state($1, ${at("$2")})`,
        [workspaceId, String(now)],
      );
      const row = rows[0];
      if (row === undefined || !row.paused) return null;
      return { pausedUntil: row.paused_until === null ? null : instant(Number(row.paused_until)) };
    },

    async personRuleFacts(mandateId, payeeId) {
      // Rule 13 (ADR 0016, migration 0022). Every workspace has a ladder.
      const rows = await sql.query<{
        night_starts: string;
        night_ends: string;
        timezone: string;
        bank_change_hold_hours: number;
        allow_night: boolean;
        settled: boolean | null;
        changed_at: string | null;
      }>(
        `select to_char(l.night_starts, 'HH24:MI') as night_starts,
                to_char(l.night_ends, 'HH24:MI') as night_ends,
                l.timezone, l.bank_change_hold_hours,
                coalesce((select m.allow_night from public.mandates m where m.id = $2::uuid), false)
                  as allow_night,
                case when $3::uuid is null then null
                     else app.payee_has_settled($1, $3::uuid) end as settled,
                (select ${ms("p.created_at")} from public.payees p
                 where p.id = $3::uuid and p.replaces_payee_id is not null) as changed_at
         from app.current_ladder($1) l`,
        [workspaceId, mandateId, payeeId],
      );
      const row = rows[0];
      if (row === undefined) throw new Error(`workspace ${workspaceId} has no approval ladder`);
      return {
        payeeHasSettled: payeeId === null ? null : row.settled === true,
        bankChangedAt: row.changed_at === null ? null : toInstant(row.changed_at),
        bankChangeHoldHours: row.bank_change_hold_hours,
        nightStarts: row.night_starts,
        nightEnds: row.night_ends,
        timezone: row.timezone,
        allowNight: row.allow_night,
      };
    },

    async findByIdempotencyKey(agentId, key) {
      const rows = await sql.query<IntentRow>(
        `${SELECT_INTENT} where i.agent_id = $1 and i.idempotency_key = $2`,
        [agentId, key],
      );
      return rows[0] === undefined ? null : toIntent(rows[0]);
    },

    async mandateInForce(agentId, now, currency) {
      const rows = await sql.query<MandateRow>(
        `select id, workspace_id, agent_id, version, purpose, currency, period,
                budget_minor::text as budget_minor, single_cap_minor::text as single_cap_minor,
                approval_threshold_minor::text as approval_threshold_minor,
                payee_rules, max_requests_per_hour, time_window,
                ${ms("active_from")} as active_from,
                case when revoked_at is null then null else ${ms("revoked_at")} end as revoked_at
         from public.mandates
         where agent_id = $1 and ($3::text is null or currency = $3::text)
         order by (active_from <= ${at("$2")}) desc, version desc
         limit 1`,
        [agentId, String(now), currency ?? null],
      );
      return rows[0] === undefined ? null : toMandate(rows[0]);
    },

    async findPayee(payeeId) {
      const rows = await sql.query<PayeeRow>(
        `select id, workspace_id, kind, label, tags, bank_code, account_number, verified_name,
                biller_id, customer_ref, status,
                ${ms("active_from")} as active_from, ${ms("created_at")} as created_at
         from public.payees where id = $1`,
        [payeeId],
      );
      return rows[0] === undefined ? null : toPayee(rows[0]);
    },

    async countRequestsSince(agentId, since, excluding) {
      const rows = await sql.query<{ n: number }>(
        `select count(*)::int as n from public.spend_intents
         where agent_id = $1 and created_at >= ${at("$2")}
           and ($3::uuid is null or id <> $3::uuid)`,
        [agentId, String(since), excluding ?? null],
      );
      return rows[0]?.n ?? 0;
    },

    async keySpendSince(keyId, since) {
      // Dollars count at their locked quote, else their newest quote; with
      // no quote yet they come back as cents for the use case to convert.
      const rows = await sql.query<{ naira: string; usd: string }>(
        `select
           coalesce(sum(case when i.currency = 'NGN' then i.amount_minor
                             else coalesce(q.sell_minor, 0) end), 0)::text as naira,
           coalesce(sum(case when i.currency <> 'NGN' and q.sell_minor is null
                             then i.amount_minor else 0 end), 0)::text as usd
         from public.spend_intents i
         left join lateral (
           select f.sell_minor from public.fx_quotes f
           where f.intent_id = i.id
           order by (f.locked_at is not null) desc, f.created_at desc
           limit 1
         ) q on true
         where i.api_key_id = $1 and i.created_at >= ${at("$2")}
           and i.status = any(string_to_array($3, ','))`,
        [keyId, String(since), KEY_DAY_STATUSES.join(",")],
      );
      return {
        nairaMinor: BigInt(rows[0]?.naira ?? "0"),
        unquotedUsdMinor: BigInt(rows[0]?.usd ?? "0"),
      };
    },

    async committedSpend(agentId, currency, window) {
      const rows = await sql.query<{ total: string }>(
        `select coalesce(sum(amount_minor), 0)::text as total from public.spend_intents
         where agent_id = $1 and currency = $2
           and created_at >= ${at("$3")} and created_at < ${at("$4")}
           and status = any(string_to_array($5, ','))`,
        [agentId, currency, String(window.start), String(window.end), COMMITTED_STATUSES.join(",")],
      );
      return Money.of(BigInt(rows[0]?.total ?? "0"), currency);
    },

    async record(n: NewIntent) {
      const [first, ...rest] = n.path;
      if (first !== "submitted") throw new Error("a new intent starts as submitted");
      const rows = await sql.query<{ id: string; created_at: string }>(
        `insert into public.spend_intents
           (workspace_id, agent_id, mandate_id, idempotency_key, request_hash, rail,
            amount_minor, currency, merchant, payee_id, unknown_payee_id, task, reason,
            status, created_at, api_key_id, prepared_by, standing_approval_minor,
            owner_pass_limits, owner_pass_by, payee_confirmed_by)
         -- A payee id RLS cannot see goes to unknown_payee_id (migration 0009).
         select $1, $2, $3, $4, $5, $6, $7::bigint, $8, $9, p.id,
                case when p.id is null then $10::uuid end, $11, $12, 'submitted',
                ${at("$13")}, $14::uuid, $15::uuid, $16::bigint, $17::text[], $18::uuid,
                $19::uuid
         from (select 1) one
         left join public.payees p on p.id = $10::uuid
         returning id, ${ms("created_at")} as created_at`,
        [
          workspaceId,
          n.agentId,
          n.mandateId,
          n.idempotencyKey,
          n.requestHash,
          n.rail,
          n.amount.minor.toString(),
          n.amount.currency,
          n.merchant,
          n.payeeId,
          n.task,
          n.reason,
          String(n.createdAt),
          n.apiKeyId ?? null,
          n.preparedBy ?? null,
          n.standingApproval?.minor.toString() ?? null,
          n.ownerPass === undefined || n.ownerPass === null ? null : [...n.ownerPass.rules],
          n.ownerPass?.by ?? null,
          n.payeeConfirmedBy ?? null,
        ],
      );
      const row = rows[0];
      if (row === undefined) throw new Error("insert returned no row");
      // Walk the lifecycle one move at a time; the database's guard checks each.
      for (const status of rest) {
        await sql.query("update public.spend_intents set status = $1 where id = $2", [
          status,
          row.id,
        ]);
      }
      if (n.decision !== null) await writeDecision(sql, workspaceId, row.id, n.decision);
      const decision: StoredDecision | null = n.decision;
      const fx = n.quote === null ? null : await insertQuote(sql, workspaceId, row.id, n.quote);
      return {
        id: IntentId(row.id),
        agentId: n.agentId,
        mandateId: n.mandateId,
        idempotencyKey: n.idempotencyKey,
        requestHash: n.requestHash,
        rail: n.rail,
        amount: n.amount,
        merchant: n.merchant,
        payeeId: n.payeeId,
        task: n.task,
        reason: n.reason,
        status: rest[rest.length - 1] ?? "submitted",
        decision,
        fx,
        createdAt: toInstant(row.created_at),
      };
    },

    async paymentHistory(agentId, target, amount, duplicatesSince, limit, excluding) {
      // One round trip, two small lookups. Not a shared CTE: Postgres
      // materialised it and read every one of the agent's intents, 75 ms at
      // 100,000 of them. Each lookup alone stops early on the agent index:
      // about 1.5 ms (Unit 6 Optimizer).
      const sameTarget = `agent_id = $1 and currency = $2
             and ($3::text is null or merchant = $3::text)
             and ($4::uuid is null or payee_id = $4::uuid)
             and ($5::uuid is null or id <> $5::uuid)`;
      const rows = await sql.query<{ amounts: string[] | null; duplicates: number }>(
        `select
           (select array_agg(amount_minor::text) from (
              select amount_minor from public.spend_intents
              where ${sameTarget} and status = any(string_to_array($6, ','))
              order by created_at desc limit $7
            ) latest) as amounts,
           (select count(*)::int from public.spend_intents
            where ${sameTarget} and status = any(string_to_array($8, ','))
              and amount_minor = $9::bigint and created_at >= ${at("$10")}) as duplicates`,
        [
          agentId,
          amount.currency,
          target.merchant ?? null,
          target.payeeId ?? null,
          excluding,
          COMMITTED_STATUSES.join(","),
          limit,
          DUPLICATE_STATUSES,
          amount.minor.toString(),
          String(duplicatesSince),
        ],
      );
      const row = rows[0];
      return {
        priorAmounts: (row?.amounts ?? []).map((m) => Money.of(BigInt(m), amount.currency)),
        duplicatesInWindow: row?.duplicates ?? 0,
      };
    },

    async findCachedIntentCheck(questionHash, since) {
      const rows = await sql.query<CachedIntentCheck>(
        `select verdict, reason, model from public.intent_checks
         where question_hash = $1 and created_at >= ${at("$2")}
         order by created_at desc limit 1`,
        [questionHash, String(since)],
      );
      return rows[0] ?? null;
    },

    async saveIntentCheck(questionHash, check, createdAt) {
      await sql.query(
        `insert into public.intent_checks
           (workspace_id, question_hash, verdict, reason, model, created_at)
         values ($1, $2, $3, $4, $5, ${at("$6")})`,
        [workspaceId, questionHash, check.verdict, check.reason, check.model, String(createdAt)],
      );
    },

    async finishEvaluation(intent, status, decision, quote) {
      // The guard trigger refuses any move but evaluating -> a final status.
      const rows = await sql.query<{ id: string }>(
        `update public.spend_intents set status = $1
         where id = $2 and status = 'evaluating' returning id`,
        [status, intent.id],
      );
      if (rows[0] === undefined) throw new Error(`intent ${intent.id} is not evaluating`);
      await writeDecision(sql, workspaceId, intent.id, decision);
      const fx = quote === null ? intent.fx : await insertQuote(sql, workspaceId, intent.id, quote);
      return { ...intent, status, decision, fx };
    },

    async findIntent(agentId, id) {
      const rows = await sql.query<IntentRow>(
        `${SELECT_INTENT} where i.id = $1 and i.agent_id = $2`,
        [id, agentId],
      );
      return rows[0] === undefined ? null : toIntent(rows[0]);
    },

    // FxTransaction (ADR 0008, 2.7).

    async findIntentById(id) {
      const rows = await sql.query<IntentRow>(`${SELECT_INTENT} where i.id = $1`, [id]);
      return rows[0] === undefined ? null : toIntent(rows[0]);
    },

    async fxToleranceBps() {
      const rows = await sql.query<{ bps: number }>(
        "select fx_tolerance_bps as bps from public.workspaces where id = $1",
        [workspaceId],
      );
      const row = rows[0];
      if (row === undefined) throw new Error("the workspace is not visible");
      return row.bps;
    },

    async quotesFor(intentId) {
      const rows = await sql.query<QuoteRow>(
        `select ${QUOTE_COLUMNS("")} from public.fx_quotes q
         where q.intent_id = $1 order by q.created_at, q.id`,
        [intentId],
      );
      return rows.map(toQuote);
    },

    saveQuote(intentId, quote) {
      return insertQuote(sql, workspaceId, intentId, quote);
    },

    async lockQuote(quoteId, lockAt) {
      // The guard (0005) allows this one change; the check refuses a late lock.
      const rows = await sql.query<{ id: string }>(
        `update public.fx_quotes set locked_at = ${at("$2")}
         where id = $1 and locked_at is null and expires_at >= ${at("$2")}
         returning id`,
        [quoteId, String(lockAt)],
      );
      return rows[0] !== undefined;
    },

    recordDecision(intentId, decision) {
      return writeDecision(sql, workspaceId, intentId, decision);
    },

    // AgentViewTransaction and ApprovalTransaction (ADR 0012).

    async spendInWindow(agentId, currency, window) {
      const rows = await sql.query<{ committed: string; held: string }>(
        `select
           coalesce(sum(amount_minor) filter (where status = any(string_to_array($5, ','))), 0)::text
             as committed,
           coalesce(sum(amount_minor) filter (where status = 'awaiting_approval'), 0)::text as held
         from public.spend_intents
         where agent_id = $1 and currency = $2
           and created_at >= ${at("$3")} and created_at < ${at("$4")}`,
        [agentId, currency, String(window.start), String(window.end), COMMITTED_STATUSES.join(",")],
      );
      return {
        committed: Money.of(BigInt(rows[0]?.committed ?? "0"), currency),
        awaitingApproval: Money.of(BigInt(rows[0]?.held ?? "0"), currency),
      };
    },

    async payees() {
      const rows = await sql.query<PayeeRow>(
        `select id, workspace_id, kind, label, tags, bank_code, account_number, verified_name,
                biller_id, customer_ref, status,
                ${ms("active_from")} as active_from, ${ms("created_at")} as created_at
         from public.payees order by label, id`,
      );
      return rows.map(toPayee);
    },

    async isApprover(userId) {
      if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(userId)) {
        return false;
      }
      const rows = await sql.query<{ ok: boolean }>(
        `select exists (
           select 1 from public.members
           where user_id = $1::uuid and role in ('owner', 'approver')
         ) as ok`,
        [userId],
      );
      return rows[0]?.ok === true;
    },

    async approve(intentId, decision, userId, note) {
      // The guard trigger allows awaiting_approval -> approved; the outbox
      // trigger queues execution in this same transaction (0013).
      const rows = await sql.query<{ id: string }>(
        `update public.spend_intents set status = 'approved'
         where id = $1 and status = 'awaiting_approval' returning id`,
        [intentId],
      );
      if (rows[0] === undefined) return false;
      await sql.query(
        `insert into public.decisions (workspace_id, intent_id, outcome, checks, decided_by, reason)
         values ($1, $2, $3, $4::text::jsonb, $5, $6)`,
        [
          workspaceId,
          intentId,
          decision.outcome,
          JSON.stringify(decision.checks),
          userId.toLowerCase(),
          note,
        ],
      );
      return true;
    },
  };
}

export function postgresIntentStore(
  db: Database,
): IntentStore & FxStore & AgentViewStore & ApprovalStore {
  return {
    inWorkspace<T>(workspaceId: WorkspaceId, fn: (tx: AllTransactions) => Promise<T>): Promise<T> {
      return db.transaction(async (sql) => {
        // One round trip: the workspace for RLS, and limits so a held lock
        // or a slow query fails fast (and the agent retries with the same
        // Idempotency-Key) instead of hanging until the platform kills it.
        await sql.query(
          `select set_config('app.workspace_id', $1, true),
                  set_config('lock_timeout', '${LOCK_TIMEOUT_MS}', true),
                  set_config('statement_timeout', '${STATEMENT_TIMEOUT_MS}', true)`,
          [workspaceId],
        );
        return fn(intentTransaction(sql, workspaceId));
      });
    },
  };
}
