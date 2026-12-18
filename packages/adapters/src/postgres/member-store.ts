/**
 * What people need, over Postgres (ADR 0013): finding a person's workspace,
 * the inbox, one intent's story, reject, the record of a person's writes,
 * and expiring held intents. Same conventions as intent-store.ts: every
 * transaction sets app.workspace_id first, so RLS shows one workspace.
 */
import type {
  DecisionRecord,
  ExpiryStore,
  MemberDirectory,
  MemberRole,
  MemberStore,
  MemberTransaction,
  StoredAction,
  StoredDecision,
} from "@ase/application";
import { IntentId, WorkspaceId, type DecisionCheck, type Outcome } from "@ase/domain";
import {
  LOCK_TIMEOUT_MS,
  SELECT_INTENT,
  STATEMENT_TIMEOUT_MS,
  at,
  ms,
  toInstant,
  toIntent,
  type IntentRow,
} from "./intent-store";
import type { Database, Sql } from "./sql";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** The message an agent reads when nobody decided in time (Q4 a). */
export const EXPIRED_MESSAGE =
  "No one approved or rejected this within 24 hours, so it expired. Ask again if it is still needed.";

async function scope(sql: Sql, workspaceId: string): Promise<void> {
  await sql.query(
    `select set_config('app.workspace_id', $1, true),
            set_config('lock_timeout', '${LOCK_TIMEOUT_MS}', true),
            set_config('statement_timeout', '${STATEMENT_TIMEOUT_MS}', true)`,
    [workspaceId],
  );
}

export function postgresMemberDirectory(db: Database): MemberDirectory {
  return {
    async workspacesOf(userId) {
      if (!UUID.test(userId)) return [];
      const rows = await db.query<{ workspace_id: string; role: MemberRole }>(
        "select * from app.member_workspaces($1::uuid)",
        [userId],
      );
      return rows.map((r) => ({ workspaceId: WorkspaceId(r.workspace_id), role: r.role }));
    },
  };
}

/**
 * awaiting_approval -> rejected, with the person's block decision and the
 * reason kept as the failure the agent reads. False if it moved first.
 */
export async function rejectHeld(
  sql: Sql,
  workspaceId: string,
  id: string,
  decision: StoredDecision,
  userId: string,
  reason: string,
): Promise<boolean> {
  const rows = await sql.query<{ id: string }>(
    `update public.spend_intents set status = 'rejected'
     where id = $1 and status = 'awaiting_approval' returning id`,
    [id],
  );
  if (rows[0] === undefined) return false;
  await sql.query(
    `insert into public.decisions (workspace_id, intent_id, outcome, checks, decided_by, reason)
     values ($1, $2, $3, $4::text::jsonb, $5, $6)`,
    [
      workspaceId,
      id,
      decision.outcome,
      JSON.stringify(decision.checks),
      userId.toLowerCase(),
      reason,
    ],
  );
  // The agent reads why through GET /v1/intents/:id (Q5 a).
  await sql.query(
    `insert into public.intent_failures (workspace_id, intent_id, code, message)
     values ($1, $2, 'rejected_by_person', $3)`,
    [workspaceId, id, reason],
  );
  return true;
}

function transaction(sql: Sql, workspaceId: string): MemberTransaction {
  const tx: MemberTransaction = {
    async inbox(after, limit) {
      // Ordered and compared at millisecond precision, the precision the
      // cursor travels in, so a page never skips or repeats a row.
      const created = "date_trunc('milliseconds', i.created_at)";
      const rows = await sql.query<IntentRow & { agent_name: string }>(
        `select x.*, a.name as agent_name
         from (
           ${SELECT_INTENT}
           where i.status = 'awaiting_approval'
             and ($1::text is null or (${created}, i.id) < (${at("$1")}, $2::uuid))
           order by ${created} desc, i.id desc
           limit $3
         ) x
         join public.agents a on a.id = x.agent_id
         order by x.created_at::bigint desc, x.id desc`,
        [after === null ? null : String(after.createdAt), after?.id ?? null, limit],
      );
      return rows.map((r) => ({ intent: toIntent(r), agentName: r.agent_name }));
    },

    async findIntentById(id) {
      if (!UUID.test(id)) return null;
      const rows = await sql.query<IntentRow>(`${SELECT_INTENT} where i.id = $1`, [id]);
      return rows[0] === undefined ? null : toIntent(rows[0]);
    },

    async agentName(agentId) {
      const rows = await sql.query<{ name: string }>(
        "select name from public.agents where id = $1",
        [agentId],
      );
      return rows[0]?.name ?? null;
    },

    async decisions(id) {
      const rows = await sql.query<{
        outcome: Outcome;
        checks: DecisionCheck[];
        decided_by: string;
        reason: string | null;
        decided_at: string;
      }>(
        `select outcome, checks, decided_by, reason, ${ms("decided_at")} as decided_at
         from public.decisions where intent_id = $1 order by decided_at, id`,
        [id],
      );
      return rows.map((r): DecisionRecord => ({
        outcome: r.outcome,
        checks: r.checks,
        decidedBy: r.decided_by,
        reason: r.reason,
        decidedAt: toInstant(r.decided_at),
      }));
    },

    async failure(id) {
      const rows = await sql.query<{ code: string; message: string; created_at: string }>(
        `select code, message, ${ms("created_at")} as created_at
         from public.intent_failures where intent_id = $1`,
        [id],
      );
      const r = rows[0];
      return r === undefined
        ? null
        : { code: r.code, message: r.message, createdAt: toInstant(r.created_at) };
    },

    async isApprover(userId) {
      if (!UUID.test(userId)) return false;
      const rows = await sql.query<{ ok: boolean }>(
        `select exists (
           select 1 from public.members
           where user_id = $1::uuid and role in ('owner', 'approver')
             -- RLS already limits this to the workspace; said again so the
             -- rule holds even if a policy is ever loosened.
             and workspace_id = app.current_workspace()
         ) as ok`,
        [userId],
      );
      return rows[0]?.ok === true;
    },

    reject(id, decision, userId, reason) {
      return rejectHeld(sql, workspaceId, id, decision, userId, reason);
    },

    async findAction(userId, key) {
      const rows = await sql.query<{
        request_hash: string;
        http_status: number;
        response: Record<string, unknown>;
      }>(
        `select request_hash, http_status, response from public.member_actions
         where user_id = $1::uuid and idempotency_key = $2`,
        [userId, key],
      );
      const r = rows[0];
      return r === undefined
        ? null
        : { requestHash: r.request_hash, httpStatus: r.http_status, response: r.response };
    },

    async saveAction(userId, key, action) {
      const inserted = await sql.query<{ id: string }>(
        `insert into public.member_actions
           (workspace_id, user_id, idempotency_key, request_hash, http_status, response)
         values ($1, $2::uuid, $3, $4, $5, $6::text::jsonb)
         on conflict (workspace_id, user_id, idempotency_key) do nothing
         returning id`,
        [
          workspaceId,
          userId,
          key,
          action.requestHash,
          action.httpStatus,
          JSON.stringify(action.response),
        ],
      );
      if (inserted[0] !== undefined) return { action, inserted: true };
      const earlier: StoredAction | null = await tx.findAction(userId, key);
      if (earlier === null) throw new Error("member action vanished after a conflict");
      return { action: earlier, inserted: false };
    },
  };
  return tx;
}

export function postgresMemberStore(db: Database): MemberStore {
  return {
    inWorkspace(workspaceId, fn) {
      return db.transaction(async (sql) => {
        await scope(sql, workspaceId);
        return fn(transaction(sql, workspaceId));
      });
    },
  };
}

export function postgresExpiryStore(db: Database): ExpiryStore {
  return {
    async due(before, limit) {
      const rows = await db.query<{ id: string; workspace_id: string }>(
        `select * from app.held_intents_due(${at("$1")}, $2)`,
        [String(before), limit],
      );
      return rows.map((r) => ({ id: IntentId(r.id), workspaceId: WorkspaceId(r.workspace_id) }));
    },

    expire(workspaceId, id, before) {
      return db.transaction(async (sql) => {
        await scope(sql, workspaceId);
        const rows = await sql.query<{ id: string }>(
          `update public.spend_intents set status = 'expired'
           where id = $1 and status = 'awaiting_approval' and created_at < ${at("$2")}
           returning id`,
          [id, String(before)],
        );
        if (rows[0] === undefined) return false;
        await sql.query(
          `insert into public.intent_failures (workspace_id, intent_id, code, message)
           values ($1, $2, 'approval_expired', $3)`,
          [workspaceId, id, EXPIRED_MESSAGE],
        );
        return true;
      });
    },
  };
}
