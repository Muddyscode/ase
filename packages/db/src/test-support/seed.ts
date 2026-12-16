/**
 * One complete workspace: a row in every table, inserted as the database
 * owner (which bypasses RLS), so RLS tests can count what each actor sees.
 */
import { createHash, randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";

const hex64 = (c: string) => c.repeat(64).slice(0, 64);

/** A receipt hash as the link trigger recomputes it (migration 0017). */
export function receiptHash(
  workspaceId: string,
  seq: number,
  prevHash: string | null,
  canonical: string,
): string {
  return createHash("sha256")
    .update(`ase-receipt-v1\n${workspaceId}\n${seq}\n${prevHash ?? ""}\n${canonical}`, "utf8")
    .digest("hex");
}

/** A well-formed signature and key id: the database checks their shape, the verifier their truth. */
export const FAKE_SIGNATURE = `${"A".repeat(86)}==`;
export const FAKE_KEY_ID = "0123456789abcdef";

export interface SeededWorkspace {
  readonly workspaceId: string;
  readonly ownerId: string;
  readonly approverId: string;
  readonly agentId: string;
  readonly walletId: string;
  readonly holdId: string;
  readonly usdMandateId: string;
  readonly ngnMandateId: string;
  readonly payeeId: string;
  readonly cardIntentId: string;
  readonly transferIntentId: string;
  /** A transfer being paid (status `sending`), which owns the seeded attempt. */
  readonly sendingIntentId: string;
  readonly cardId: string;
  readonly attemptId: string;
  readonly fxQuoteId: string;
}

/** Every workspace-owned table, for "sees only its own rows" checks. */
export const WORKSPACE_TABLES = [
  "members",
  "agents",
  "ledger_accounts",
  "ledger_entries",
  "mandates",
  "payees",
  "spend_intents",
  "decisions",
  "fx_quotes",
  "rail_attempts",
  "cards",
  "card_authorisations",
  "receipts",
  "outbox",
  "intent_checks",
  "intent_failures",
  "webhook_events",
  "settlement_events",
  "approval_ladders",
] as const;

export const ALL_TABLES = ["workspaces", ...WORKSPACE_TABLES] as const;

let prefix = 0;

export async function seedWorkspace(db: PGlite, name: string): Promise<SeededWorkspace> {
  const s: SeededWorkspace = {
    workspaceId: randomUUID(),
    ownerId: randomUUID(),
    approverId: randomUUID(),
    agentId: randomUUID(),
    walletId: randomUUID(),
    holdId: randomUUID(),
    usdMandateId: randomUUID(),
    ngnMandateId: randomUUID(),
    payeeId: randomUUID(),
    cardIntentId: randomUUID(),
    transferIntentId: randomUUID(),
    sendingIntentId: randomUUID(),
    cardId: randomUUID(),
    attemptId: randomUUID(),
    fxQuoteId: randomUUID(),
  };
  prefix += 1;
  const txn = randomUUID();
  await db.transaction(async (tx) => {
    const q = (sql: string, params: unknown[]) => tx.query(sql, params);
    await q("insert into workspaces (id, name) values ($1, $2)", [s.workspaceId, name]);
    await q("insert into auth.users (id) values ($1), ($2)", [s.ownerId, s.approverId]);
    await q(
      `insert into members (workspace_id, user_id, role, approval_limit_minor)
       values ($1, $2, 'owner', null), ($1, $3, 'approver', 500000000)`,
      [s.workspaceId, s.ownerId, s.approverId],
    );
    await q(
      `insert into agents (id, workspace_id, name, api_key_hash, key_prefix)
       values ($1, $2, 'Ops agent', $3, $4)`,
      [s.agentId, s.workspaceId, hex64("a"), `ase_test${prefix}`],
    );
    await q(
      `insert into ledger_accounts (id, workspace_id, kind, currency)
       values ($1, $3, 'wallet', 'NGN'), ($2, $3, 'hold', 'NGN')`,
      [s.walletId, s.holdId, s.workspaceId],
    );
    await q(
      `insert into ledger_entries (workspace_id, txn_id, account_id, amount_minor, currency)
       values ($1, $2, $3, -500000, 'NGN'), ($1, $2, $4, 500000, 'NGN')`,
      [s.workspaceId, txn, s.walletId, s.holdId],
    );
    await q(
      `insert into mandates (id, workspace_id, agent_id, version, purpose, currency, period,
         budget_minor, single_cap_minor, approval_threshold_minor, payee_rules,
         max_requests_per_hour, active_from)
       values
       ($1, $3, $4, 1, 'Cloud and AI tools', 'USD', 'month', 50000, 10000, 5000,
        '{"card": {"mode": "allow", "merchants": ["openai.com"]}}', 10, now()),
       ($2, $3, $4, 2, 'Rider payouts', 'NGN', 'week', 20000000, 500000, 400000,
        '{"transfer": {"payeeIds": [], "tags": ["riders"]}}', 60, now())`,
      [s.usdMandateId, s.ngnMandateId, s.workspaceId, s.agentId],
    );
    await q(
      `insert into payees (id, workspace_id, kind, label, tags, bank_code, account_number,
         verified_name, added_by, active_from)
       values ($1, $2, 'bank_account', 'Rider: Emeka O.', '{riders}', '058', $3,
         'EMEKA OKONKWO', $4, now())`,
      [s.payeeId, s.workspaceId, `01234567${String(prefix).padStart(2, "0")}`, s.ownerId],
    );
    await q(
      `insert into spend_intents (id, workspace_id, agent_id, mandate_id, idempotency_key,
         request_hash, rail, amount_minor, currency, merchant, task, reason)
       values ($1, $2, $3, $4, 'key-card', $5, 'card', 5000, 'USD', 'openai.com',
         'Top up API credits', 'Credits at 8%')`,
      [s.cardIntentId, s.workspaceId, s.agentId, s.usdMandateId, hex64("b")],
    );
    await q(
      `insert into spend_intents (id, workspace_id, agent_id, mandate_id, idempotency_key,
         request_hash, rail, amount_minor, currency, payee_id, task, reason)
       values ($1, $2, $3, $4, 'key-transfer', $5, 'transfer', 350000, 'NGN', $6,
         'Pay rider for order 4821', 'Delivered')`,
      [s.transferIntentId, s.workspaceId, s.agentId, s.ngnMandateId, hex64("c"), s.payeeId],
    );
    await q(
      `insert into spend_intents (id, workspace_id, agent_id, mandate_id, idempotency_key,
         request_hash, rail, amount_minor, currency, payee_id, task, reason)
       values ($1, $2, $3, $4, 'key-sending', $5, 'transfer', 250000, 'NGN', $6,
         'Pay rider for order 4822', 'Delivered')`,
      [s.sendingIntentId, s.workspaceId, s.agentId, s.ngnMandateId, hex64("e"), s.payeeId],
    );
    for (const status of ["evaluating", "approved", "funding", "sending"]) {
      await q("update spend_intents set status = $1 where id = $2", [status, s.sendingIntentId]);
    }
    await q(
      `insert into decisions (workspace_id, intent_id, outcome, checks, decided_by)
       values ($1, $2, 'approve', '[]', 'engine')`,
      [s.workspaceId, s.cardIntentId],
    );
    await q(
      `insert into fx_quotes (id, workspace_id, intent_id, rate_micro, sell_minor, buy_minor,
         expires_at, source, rate_as_of)
       values ($1, $2, $3, 153840000000, 7692000, 5000, now() + interval '60 seconds',
         'mock', now())`,
      [s.fxQuoteId, s.workspaceId, s.cardIntentId],
    );
    await q(
      `insert into rail_attempts (id, workspace_id, intent_id, rail, provider_id, attempt_no,
         idempotency_key, status)
       values ($1, $2, $3, 'transfer', 'mock-transfer', 1, 'att-1', 'unknown')`,
      [s.attemptId, s.workspaceId, s.sendingIntentId],
    );
    await q(
      `insert into cards (id, workspace_id, intent_id, mandate_id, issuer_id, issuer_card_ref,
         last4, kind, merchant, limit_minor, expires_at)
       values ($1, $2, $3, $4, 'mock-issuer', $5, '4242', 'single_use', 'openai.com', 5000,
         now() + interval '30 minutes')`,
      [s.cardId, s.workspaceId, s.cardIntentId, s.usdMandateId, `card-${prefix}`],
    );
    await q(
      `insert into card_authorisations (workspace_id, card_id, intent_id, amount_minor, currency, outcome)
       values ($1, $2, $3, 5000, 'USD', 'approve')`,
      [s.workspaceId, s.cardId, s.cardIntentId],
    );
    await q(
      `insert into receipts (workspace_id, intent_id, seq, kind, canonical, hash, signature, key_id)
       values ($1, $2, 1, 'receipt', '{}', $3, $4, $5)`,
      [
        s.workspaceId,
        s.cardIntentId,
        receiptHash(s.workspaceId, 1, null, "{}"),
        FAKE_SIGNATURE,
        FAKE_KEY_ID,
      ],
    );
    await q(`insert into outbox (workspace_id, kind, payload) values ($1, 'issue_card', '{}')`, [
      s.workspaceId,
    ]);
    await q(
      `insert into intent_failures (workspace_id, intent_id, code, message)
       values ($1, $2, 'insufficient_funds', 'The wallet held less than the payment.')`,
      [s.workspaceId, s.transferIntentId],
    );
    await q(
      `insert into webhook_events (workspace_id, provider_id, rail, event_key, kind, reference,
         signature_ok, raw_body)
       values ($1, 'mock-transfer', 'transfer', $2, 'payout_update', 'att-1', true, '{}')`,
      [s.workspaceId, `evt-${prefix}`],
    );
    await q(
      `insert into settlement_events (workspace_id, intent_id, kind, amount_minor, currency, txn_id)
       values ($1, $2, 'payout_failed', 500000, 'NGN', $3)`,
      [s.workspaceId, s.transferIntentId, txn],
    );
    await q(
      `insert into intent_checks (workspace_id, question_hash, verdict, reason, model)
       values ($1, $2, 'consistent', 'Hosting fits the purpose.', 'claude-haiku-5-5')`,
      [s.workspaceId, hex64("c")],
    );
  });
  return s;
}
