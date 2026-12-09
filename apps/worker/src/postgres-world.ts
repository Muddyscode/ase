/**
 * The chaos world on Postgres: every run gets a fresh workspace, approved
 * through the real tables and triggers, and the worker reads and writes as
 * ase_app through the real stores. Rows are inserted and read back as the
 * owner, which is a test's privilege only.
 */
import { randomUUID } from "node:crypto";
import {
  postgresExecutionStore,
  postgresRailHealth,
  postgresReceiptStore,
  type Database,
  type Sql,
} from "@ase/adapters";
import { Money, instant, type IntentId, type WorkspaceId } from "@ase/domain";
import type { ChaosWorld, Observed, Run } from "./chaos";

/** 50 USD at N1,538.40 per dollar, as the seed quotes it: sell = ceil(buy * rate / 10^8). */
const RATE_MICRO = 153_840_000_000n;
const CARD_USD = 5_000n;
const CARD_NGN = 7_692_000n;
const TRANSFER_NGN = 2_500_000n;
const TOP_UP = 20_000_000n;

/** Spreads transactions over several connections, so workers really run at once. */
export function roundRobin(dbs: readonly Database[]): Database {
  let next = 0;
  const pick = (): Database => {
    const db = dbs[next % dbs.length];
    next += 1;
    if (db === undefined) throw new Error("roundRobin needs at least one database");
    return db;
  };
  return {
    query: (text, params) => pick().query(text, params),
    transaction: (fn) => pick().transaction(fn),
  };
}

async function approve(tx: Sql, intentId: string): Promise<void> {
  for (const status of ["evaluating", "approved"]) {
    await tx.query("update spend_intents set status = $1 where id = $2", [status, intentId]);
  }
}

export function postgresWorld(owner: Database, app: Database): ChaosWorld {
  return {
    store: postgresExecutionStore(app),
    health: postgresRailHealth(app),
    receipts: postgresReceiptStore(app),

    async newRun(): Promise<Run> {
      const ws = randomUUID();
      const agent = randomUUID();
      const user = randomUUID();
      const usd = randomUUID();
      const ngn = randomUUID();
      const payee = randomUUID();
      const card = randomUUID();
      const transfer = randomUUID();
      const prefix = `ase_${randomUUID().replaceAll("-", "").slice(0, 12)}`;
      const hex = (c: string) => c.repeat(64);
      await owner.transaction(async (tx) => {
        await tx.query("insert into workspaces (id, name) values ($1, 'Chaos')", [ws]);
        await tx.query("insert into auth.users (id) values ($1)", [user]);
        await tx.query(
          `insert into members (workspace_id, user_id, role) values ($1, $2, 'owner')`,
          [ws, user],
        );
        await tx.query(
          `insert into agents (id, workspace_id, name, api_key_hash, key_prefix)
           values ($1, $2, 'Chaos agent', $3, $4)`,
          [agent, ws, hex("a"), prefix],
        );
        await tx.query(
          `insert into mandates (id, workspace_id, agent_id, version, purpose, currency, period,
             budget_minor, single_cap_minor, approval_threshold_minor, payee_rules,
             max_requests_per_hour, active_from)
           values
           ($1, $3, $4, 1, 'Cloud tools', 'USD', 'month', 50000, 10000, 10000,
            '{"card": {"mode": "allow", "merchants": ["openai.com"]}}', 60, now() - interval '1 day'),
           ($2, $3, $4, 2, 'Rider payouts', 'NGN', 'week', 20000000, 5000000, 5000000,
            '{"transfer": {"payeeIds": [], "tags": ["riders"]}}', 60, now() - interval '1 day')`,
          [usd, ngn, ws, agent],
        );
        await tx.query(
          `insert into payees (id, workspace_id, kind, label, tags, bank_code, account_number,
             verified_name, added_by, active_from)
           values ($1, $2, 'bank_account', 'Rider', '{riders}', '058', '0123456789',
             'EMEKA OKONKWO', $3, now() - interval '1 day')`,
          [payee, ws, user],
        );
        // Every new payee starts cooling off, whatever the insert says (migration 0004).
        await tx.query("update payees set status = 'active' where id = $1", [payee]);
        await tx.query(
          `insert into spend_intents (id, workspace_id, agent_id, mandate_id, idempotency_key,
             request_hash, rail, amount_minor, currency, merchant, task, reason)
           values ($1, $2, $3, $4, 'chaos-card', $5, 'card', $6, 'USD', 'openai.com',
             'API credits', 'Chaos run')`,
          [card, ws, agent, usd, hex("b"), CARD_USD.toString()],
        );
        await tx.query(
          `insert into fx_quotes (workspace_id, intent_id, rate_micro, sell_minor, buy_minor,
             expires_at, source, rate_as_of, locked_at)
           values ($1, $2, $3, $4, $5, now() + interval '60 seconds', 'mock', now(), null)`,
          [ws, card, RATE_MICRO.toString(), CARD_NGN.toString(), CARD_USD.toString()],
        );
        await tx.query("update fx_quotes set locked_at = now() where intent_id = $1", [card]);
        await tx.query(
          `insert into spend_intents (id, workspace_id, agent_id, mandate_id, idempotency_key,
             request_hash, rail, amount_minor, currency, payee_id, task, reason)
           values ($1, $2, $3, $4, 'chaos-transfer', $5, 'transfer', $6, 'NGN', $7,
             'Pay rider', 'Chaos run')`,
          [transfer, ws, agent, ngn, hex("c"), TRANSFER_NGN.toString(), payee],
        );
        // Sandbox top-up: external to wallet (ADR 0009, 2.4).
        await tx.query(
          `insert into ledger_accounts (workspace_id, kind, currency)
           values ($1, 'external', 'NGN'), ($1, 'wallet', 'NGN')`,
          [ws],
        );
        await tx.query(
          `insert into ledger_entries (workspace_id, txn_id, account_id, amount_minor, currency)
           select $1, $3::uuid, a.id,
                  case a.kind when 'external' then -$2::bigint else $2::bigint end, 'NGN'
           from ledger_accounts a where a.workspace_id = $1`,
          [ws, TOP_UP.toString(), randomUUID()],
        );
        // Both approved here: the trigger writes their execute_intent jobs.
        await approve(tx, card);
        await approve(tx, transfer);
      });
      return {
        workspaceId: ws as WorkspaceId,
        cardIntentId: card as IntentId,
        transferIntentId: transfer as IntentId,
        topUp: TOP_UP,
        cardNaira: CARD_NGN,
        cardQuote: {
          sell: Money.of(CARD_NGN, "NGN"),
          buy: Money.of(CARD_USD, "USD"),
          rateMicro: RATE_MICRO,
        },
        transferNaira: TRANSFER_NGN,
      };
    },

    async nextDue(run) {
      const rows = await owner.query<{ due: string | null }>(
        `select floor(extract(epoch from min(run_after)) * 1000)::bigint::text as due
         from outbox where workspace_id = $1 and status = 'pending'`,
        [run.workspaceId],
      );
      const due = rows[0]?.due ?? null;
      return due === null ? null : instant(Number(due));
    },

    async observe(run): Promise<Observed> {
      const ws = run.workspaceId;
      const status = async (id: string) =>
        (
          await owner.query<{ status: string }>("select status from spend_intents where id = $1", [
            id,
          ])
        )[0]?.status ?? "missing";
      const cards = await owner.query<{ issuer_card_ref: string }>(
        `select issuer_card_ref from cards where intent_id = $1 and status <> 'closed'`,
        [run.cardIntentId],
      );
      const attempts = await owner.query<{
        intent_id: string;
        idempotency_key: string;
        status: string;
      }>(`select intent_id, idempotency_key, status from rail_attempts where workspace_id = $1`, [
        ws,
      ]);
      const ledger = await owner.query<{ currency: string; total: string }>(
        `select currency, sum(amount_minor)::text as total from ledger_entries
         where workspace_id = $1 group by currency`,
        [ws],
      );
      const balance = async (kind: string) =>
        BigInt(
          (
            await owner.query<{ total: string }>(
              `select coalesce(sum(e.amount_minor), 0)::text as total
               from ledger_entries e join ledger_accounts a on a.id = e.account_id
               where a.workspace_id = $1 and a.kind = $2 and a.currency = 'NGN'`,
              [ws, kind],
            )
          )[0]?.total ?? "0",
        );
      const jobs = await owner.query<{ status: string; n: number }>(
        `select status, count(*)::integer as n from outbox where workspace_id = $1 group by status`,
        [ws],
      );
      const settled = await owner.query<{ kind: string; n: number }>(
        `select kind, count(*)::integer as n from settlement_events
         where workspace_id = $1 group by kind`,
        [ws],
      );
      const hooks = await owner.query<{ n: number }>(
        `select count(*)::integer as n from webhook_events where workspace_id = $1`,
        [ws],
      );
      const total = (c: string) => BigInt(ledger.find((l) => l.currency === c)?.total ?? "0");
      const succeeded = (id: string) =>
        attempts.filter((a) => a.intent_id === id && a.status === "succeeded").length;
      return {
        cardStatus: await status(run.cardIntentId),
        transferStatus: await status(run.transferIntentId),
        storedLiveCards: cards.length,
        storedCardRefs: cards.map((c) => c.issuer_card_ref),
        cardAttempts: attempts
          .filter((a) => a.intent_id === run.cardIntentId)
          .map((a) => ({ key: a.idempotency_key, status: a.status })),
        cardSucceeded: succeeded(run.cardIntentId),
        transferSucceeded: succeeded(run.transferIntentId),
        ledgerNgn: total("NGN"),
        ledgerUsd: total("USD"),
        wallet: await balance("wallet"),
        hold: await balance("hold"),
        pendingJobs: jobs.find((j) => j.status === "pending")?.n ?? 0,
        deadJobs: jobs.find((j) => j.status === "dead")?.n ?? 0,
        settlements: Object.fromEntries(settled.map((r) => [r.kind, r.n])),
        webhooksStored: hooks[0]?.n ?? 0,
      };
    },
  };
}
