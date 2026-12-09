/**
 * ReceiptStore over Postgres (ADR 0011, migration 0017).
 *
 * Same conventions as the other stores: each workspace transaction sets
 * app.workspace_id so RLS shows one workspace; bigints leave as text;
 * times as epoch milliseconds. Appends go through the link trigger, which
 * recomputes the hash and refuses a broken link.
 */
import type { ChainSnapshot, ReceiptStore, ReceiptTransaction } from "@ase/application";
import {
  WorkspaceId,
  isIntentStatus,
  type IntentId,
  type ReceiptFacts,
  type SealedEntry,
} from "@ase/domain";
import { LOCK_TIMEOUT_MS, STATEMENT_TIMEOUT_MS } from "./intent-store";
import type { Database, Sql } from "./sql";

const ms = (column: string) => `floor(extract(epoch from ${column}) * 1000)::bigint::text`;
const iso = (text: string | null): string | null =>
  text === null ? null : new Date(Number(text)).toISOString();

interface EntryRow {
  workspace_id: string;
  seq: string;
  kind: "receipt" | "addendum";
  intent_id: string;
  receipt_seq: string | null;
  canonical: string;
  hash: string;
  prev_hash: string | null;
  signature: string;
  key_id: string;
}

const ENTRY_COLUMNS = `workspace_id, seq::text as seq, kind, intent_id, receipt_seq::text as receipt_seq,
  canonical, hash, prev_hash, signature, key_id`;

const toEntry = (r: EntryRow): SealedEntry => ({
  workspaceId: r.workspace_id,
  seq: BigInt(r.seq),
  kind: r.kind,
  intentId: r.intent_id,
  receiptSeq: r.receipt_seq === null ? null : BigInt(r.receipt_seq),
  canonical: r.canonical,
  hash: r.hash,
  prevHash: r.prev_hash,
  signature: r.signature,
  keyId: r.key_id,
});

interface IntentRow {
  id: string;
  agent_id: string;
  mandate_id: string;
  mandate_version: number;
  rail: string;
  origin: string;
  amount_minor: string;
  currency: string;
  merchant: string | null;
  task: string;
  reason: string;
  submitted_at: string;
  status: string;
  payee_id: string | null;
}

interface CheckJson {
  rule?: unknown;
  outcome?: unknown;
  code?: unknown;
}

/** A check as the receipt names it: rule, outcome, and the code when there is one. */
function checkName(c: CheckJson): string {
  const parts = [String(c.rule), String(c.outcome)];
  if (typeof c.code === "string") parts.push(c.code);
  return parts.join(":");
}

/** The receipt's facts for one intent, read as of this transaction. */
async function readFacts(sql: Sql, intentId: string): Promise<ReceiptFacts | null> {
  const [i] = await sql.query<IntentRow>(
    `select i.id, i.agent_id, i.mandate_id, m.version as mandate_version, i.rail, i.origin,
            i.amount_minor::text as amount_minor, i.currency, i.merchant, i.task, i.reason,
            ${ms("i.created_at")} as submitted_at, i.status, i.payee_id
     from public.spend_intents i
     join public.mandates m on m.id = i.mandate_id
     where i.id = $1`,
    [intentId],
  );
  if (i === undefined) return null;
  if (!isIntentStatus(i.status)) throw new Error(`spend intent ${i.id} has an unknown status`);

  const payees =
    i.payee_id === null
      ? []
      : await sql.query<{
          id: string;
          kind: "bank_account" | "biller";
          label: string;
          account_last4: string | null;
          biller_id: string | null;
          customer_ref: string | null;
        }>(
          `select id, kind, label, account_last4, biller_id, customer_ref
           from public.payees where id = $1`,
          [i.payee_id],
        );
  const decisions = await sql.query<{
    outcome: string;
    checks: CheckJson[];
    decided_by: string;
    decided_at: string;
    reason: string | null;
  }>(
    `select outcome, checks, decided_by, ${ms("decided_at")} as decided_at, reason
     from public.decisions where intent_id = $1 order by decided_at, id`,
    [intentId],
  );
  // The locked quote if there is one, else the latest offered.
  const [fx] = await sql.query<{
    id: string;
    rate_micro: string;
    sell_minor: string;
    buy_minor: string;
    locked_at: string | null;
  }>(
    `select id, rate_micro::text as rate_micro, sell_minor::text as sell_minor,
            buy_minor::text as buy_minor,
            case when locked_at is null then null else ${ms("locked_at")} end as locked_at
     from public.fx_quotes where intent_id = $1
     order by locked_at is null, created_at desc, id limit 1`,
    [intentId],
  );
  const attempts = await sql.query<{
    attempt_no: number;
    provider_id: string;
    provider_ref: string | null;
    status: string;
  }>(
    `select attempt_no, provider_id, provider_ref, status
     from public.rail_attempts where intent_id = $1 order by attempt_no`,
    [intentId],
  );
  const cards = await sql.query<{
    issuer_id: string;
    last4: string;
    limit_minor: string;
    status: string;
  }>(
    `select issuer_id, last4, limit_minor::text as limit_minor, status
     from public.cards where intent_id = $1 order by created_at, id`,
    [intentId],
  );
  const settlements = await sql.query<{
    kind: string;
    amount_minor: string;
    currency: string;
    at: string;
    txn_id: string;
  }>(
    `select kind, amount_minor::text as amount_minor, currency, ${ms("created_at")} as at, txn_id
     from public.settlement_events where intent_id = $1 order by created_at, id`,
    [intentId],
  );
  const payee = payees[0];
  return {
    intent: {
      id: i.id,
      agentId: i.agent_id,
      mandateId: i.mandate_id,
      mandateVersion: i.mandate_version,
      rail: i.rail,
      origin: i.origin,
      amountMinor: BigInt(i.amount_minor),
      currency: i.currency,
      merchant: i.merchant,
      task: i.task,
      reason: i.reason,
      submittedAt: iso(i.submitted_at) as string,
    },
    payee:
      payee === undefined
        ? null
        : {
            id: payee.id,
            kind: payee.kind,
            label: payee.label,
            accountLast4: payee.account_last4,
            billerId: payee.biller_id,
            customerRef: payee.customer_ref,
          },
    decisions: decisions.map((d) => ({
      outcome: d.outcome,
      checks: d.checks.map(checkName),
      decidedBy: d.decided_by,
      decidedAt: iso(d.decided_at) as string,
      reason: d.reason,
    })),
    fx:
      fx === undefined
        ? null
        : {
            quoteId: fx.id,
            rateMicro: BigInt(fx.rate_micro),
            sellMinor: BigInt(fx.sell_minor),
            buyMinor: BigInt(fx.buy_minor),
            lockedAt: iso(fx.locked_at),
          },
    attempts: attempts.map((a) => ({
      attemptNo: a.attempt_no,
      provider: a.provider_id,
      providerRef: a.provider_ref,
      status: a.status,
    })),
    cards: cards.map((c) => ({
      issuer: c.issuer_id,
      last4: c.last4,
      limitMinor: BigInt(c.limit_minor),
      status: c.status,
    })),
    settlements: settlements.map((x) => ({
      kind: x.kind,
      amountMinor: BigInt(x.amount_minor),
      currency: x.currency,
      at: iso(x.at) as string,
    })),
    ledgerTransactions: settlements.map((x) => x.txn_id),
    status: i.status,
  };
}

const entriesFor = (sql: Sql, intentId: string) =>
  sql
    .query<EntryRow>(
      `select ${ENTRY_COLUMNS} from public.receipts where intent_id = $1 order by seq`,
      [intentId],
    )
    .then((rows) => rows.map(toEntry));

function transaction(sql: Sql, workspaceId: WorkspaceId): ReceiptTransaction {
  return {
    async lockChain() {
      await sql.query("select app.lock_receipt_chain($1)", [workspaceId]);
    },
    facts: (intentId: IntentId) => readFacts(sql, intentId),
    entriesFor: (intentId: IntentId) => entriesFor(sql, intentId),
    async head() {
      const [r] = await sql.query<{ seq: string; hash: string }>(
        `select seq::text as seq, hash from public.receipts
         where workspace_id = $1 order by seq desc limit 1`,
        [workspaceId],
      );
      return r === undefined ? null : { seq: BigInt(r.seq), hash: r.hash };
    },
    async append(e: SealedEntry) {
      await sql.query(
        `insert into public.receipts (workspace_id, intent_id, seq, kind, receipt_seq, canonical,
           hash, prev_hash, signature, key_id)
         values ($1, $2, $3::bigint, $4, $5::bigint, $6, $7, $8, $9, $10)`,
        [
          e.workspaceId,
          e.intentId,
          e.seq.toString(),
          e.kind,
          e.receiptSeq === null ? null : e.receiptSeq.toString(),
          e.canonical,
          e.hash,
          e.prevHash,
          e.signature,
          e.keyId,
        ],
      );
    },
  };
}

/** Statuses whose intents the verifier compares with their latest entry. */
const SETTLED_STATUSES = `('blocked', 'rejected', 'expired', 'failed', 'voided', 'settled',
  'needs_attention')`;

export function postgresReceiptStore(db: Database): ReceiptStore {
  const inWorkspace = <T>(
    workspaceId: WorkspaceId,
    fn: (sql: Sql) => Promise<T>,
    snapshot = false,
  ): Promise<T> =>
    db.transaction(async (sql) => {
      // A verifier reads every row as of one moment.
      if (snapshot) await sql.query("set transaction isolation level repeatable read");
      await sql.query(
        `select set_config('app.workspace_id', $1, true),
                set_config('lock_timeout', '${LOCK_TIMEOUT_MS}', true),
                set_config('statement_timeout', '${STATEMENT_TIMEOUT_MS}', true)`,
        [workspaceId],
      );
      return fn(sql);
    });

  return {
    inWorkspace: (workspaceId, fn) =>
      inWorkspace(workspaceId, (sql) => fn(transaction(sql, workspaceId))),

    snapshot: (workspaceId) =>
      inWorkspace(
        workspaceId,
        async (sql): Promise<ChainSnapshot> => {
          const entries = (
            await sql.query<EntryRow>(
              `select ${ENTRY_COLUMNS} from public.receipts where workspace_id = $1 order by seq`,
              [workspaceId],
            )
          ).map(toEntry);
          const ids = await sql.query<{ id: string }>(
            `select i.id from public.spend_intents i
             where (i.status in ${SETTLED_STATUSES}
                    or exists (select 1 from public.receipts r where r.intent_id = i.id))
               and not exists (
                 select 1 from public.outbox o
                 where o.kind = 'seal_receipt' and o.status = 'pending'
                   and o.payload ->> 'intent_id' = i.id::text)
             order by i.id`,
          );
          const current = new Map<string, ReceiptFacts>();
          for (const { id } of ids) {
            const f = await readFacts(sql, id);
            if (f !== null) current.set(id, f);
          }
          return { entries, current };
        },
        true,
      ),

    workspaces: () =>
      db.transaction(async (sql) =>
        (await sql.query<{ id: string }>("select id from app.receipt_workspaces() as id")).map(
          (r) => WorkspaceId(r.id),
        ),
      ),

    receiptOf: (workspaceId, intentId) =>
      inWorkspace(workspaceId, async (sql) => {
        const [i] = await sql.query<{ agent_id: string }>(
          "select agent_id from public.spend_intents where id = $1",
          [intentId],
        );
        if (i === undefined) return null;
        return { agentId: i.agent_id, entries: await entriesFor(sql, intentId) };
      }),
  };
}
