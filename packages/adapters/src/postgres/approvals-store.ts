/**
 * Answering held payments over Postgres (ADR 0018, 4.5; migration 0023).
 * Builds on the intent store's transaction, which already holds the agent
 * lock, the mandate and budget reads and the move to `approved`. The
 * approvals trigger checks the rules again when an answer is written.
 */
import type {
  ApprovalsStore,
  ApprovalsTransaction,
  HeldPaymentRecord,
  MemberRole,
  StoredAnswer,
} from "@ase/application";
import {
  LOCK_TIMEOUT_MS,
  SELECT_INTENT,
  STATEMENT_TIMEOUT_MS,
  at,
  intentTransaction,
  ms,
  toInstant,
  toIntent,
  type IntentRow,
} from "./intent-store";
import { rejectHeld } from "./member-store";
import type { Database, Sql } from "./sql";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export type HeldRow = IntentRow & {
  agent_name: string | null;
  prepared_by: string | null;
  bill_recorded_by: string | null;
  bill_supplier_stopped: boolean | null;
  naira_minor: string | null;
  quoted_minor: string | null;
};

/** The intent, who prepared it, its agent and what it is worth in kobo. */
export const SELECT_HELD = SELECT_INTENT.replace(
  "select i.id,",
  `select a.name as agent_name, i.prepared_by::text as prepared_by,
          sb.recorded_by::text as bill_recorded_by,
          (sp.stopped_at is not null) as bill_supplier_stopped,
          (case when i.currency = 'NGN' then i.amount_minor
                else (select l.sell_minor from public.fx_quotes l
                      where l.intent_id = i.id and l.locked_at is not null
                      order by l.locked_at desc limit 1) end)::text as naira_minor,
          (case when i.currency = 'NGN' then i.amount_minor
                else (select q.sell_minor from public.fx_quotes q
                      where q.intent_id = i.id
                      order by q.created_at desc limit 1) end)::text as quoted_minor,
          i.id,`,
).replace(
  "from public.spend_intents i",
  `from public.spend_intents i left join public.agents a on a.id = i.agent_id
   left join public.supplier_bill_attempts sa on sa.intent_id = i.id
   left join public.supplier_bills sb on sb.id = sa.bill_id
   left join public.suppliers sp on sp.id = sb.supplier_id`,
);

interface AnswerRow {
  intent_id: string;
  user_id: string;
  step: 1 | 2;
  answer: "approve" | "decline";
  reason: string | null;
  created_at: string;
}

async function answersFor(sql: Sql, ids: readonly string[]) {
  const byIntent = new Map<string, StoredAnswer[]>();
  if (ids.length === 0) return byIntent;
  const rows = await sql.query<AnswerRow>(
    `select intent_id::text, user_id::text, step, answer, reason, ${ms("created_at")} as created_at
       from public.approvals where intent_id = any($1::uuid[])
       order by created_at, step`,
    [ids],
  );
  for (const r of rows) {
    const list = byIntent.get(r.intent_id) ?? [];
    list.push({
      userId: r.user_id,
      step: r.step,
      answer: r.answer,
      reason: r.reason,
      createdAt: toInstant(r.created_at),
    });
    byIntent.set(r.intent_id, list);
  }
  return byIntent;
}

/** Rows of SELECT_HELD, with each payment's answers, in one more query. */
export async function heldRecords(
  sql: Sql,
  rows: readonly HeldRow[],
): Promise<HeldPaymentRecord[]> {
  const answers = await answersFor(
    sql,
    rows.map((r) => r.id),
  );
  return rows.map((r) => ({
    intent: toIntent(r),
    agentName: r.agent_name ?? "Unknown agent",
    preparedBy: r.prepared_by,
    bill:
      r.bill_recorded_by === null
        ? null
        : { recordedBy: r.bill_recorded_by, supplierStopped: r.bill_supplier_stopped === true },
    nairaMinor: r.naira_minor === null ? null : BigInt(r.naira_minor),
    quotedNairaMinor: r.quoted_minor === null ? null : BigInt(r.quoted_minor),
    answers: answers.get(r.id) ?? [],
  }));
}

function transaction(sql: Sql, workspaceId: string): ApprovalsTransaction {
  const base = intentTransaction(sql, workspaceId);

  return {
    ...base,

    async answerer(userId) {
      if (!UUID.test(userId)) return null;
      const rows = await sql.query<{ role: MemberRole; limit_minor: string | null }>(
        `select role, approval_limit_minor::text as limit_minor from public.members
         where workspace_id = $1 and user_id = $2::uuid`,
        [workspaceId, userId],
      );
      const r = rows[0];
      return r === undefined
        ? null
        : {
            userId,
            role: r.role,
            limitMinor: r.limit_minor === null ? null : BigInt(r.limit_minor),
          };
    },

    async singleApproverMax() {
      const rows = await sql.query<{ max: string }>(
        `select single_approver_max_minor::text as max from public.approval_ladders
         where workspace_id = $1 order by version desc limit 1`,
        [workspaceId],
      );
      if (rows[0] === undefined) throw new Error("workspace has no approval ladder");
      return BigInt(rows[0].max);
    },

    async held(id) {
      if (!UUID.test(id)) return null;
      const rows = await sql.query<HeldRow>(`${SELECT_HELD} where i.id = $1`, [id]);
      return (await heldRecords(sql, rows))[0] ?? null;
    },

    async waiting(limit, after) {
      const rows = await sql.query<HeldRow>(
        `${SELECT_HELD} where i.status = 'awaiting_approval'
           and ($2::uuid is null or (i.created_at, i.id) >
             (select p.created_at, p.id from public.spend_intents p where p.id = $2::uuid))
         order by i.created_at, i.id limit $1`,
        [limit, after],
      );
      return heldRecords(sql, rows);
    },

    async addAnswer(input) {
      await sql.query(
        `insert into public.approvals
           (workspace_id, intent_id, user_id, step, answer, reason, signed_in_at)
         values ($1, $2, $3, $4, $5, $6, ${at("$7")})`,
        [
          workspaceId,
          input.intentId,
          input.userId,
          input.step,
          input.answer,
          input.reason,
          String(input.signedInAt),
        ],
      );
    },

    reject(id, decision, userId, reason) {
      return rejectHeld(sql, workspaceId, id, decision, userId, reason);
    },
  };
}

/** Every transaction sets the workspace first, so RLS shows one workspace. */
export async function approvalsScope(sql: Sql, workspaceId: string): Promise<void> {
  await sql.query(
    `select set_config('app.workspace_id', $1, true),
            set_config('lock_timeout', '${LOCK_TIMEOUT_MS}', true),
            set_config('statement_timeout', '${STATEMENT_TIMEOUT_MS}', true)`,
    [workspaceId],
  );
}

export function postgresApprovalsStore(db: Database): ApprovalsStore {
  return {
    inWorkspace(workspaceId, fn) {
      return db.transaction(async (sql) => {
        await approvalsScope(sql, workspaceId);
        return fn(transaction(sql, workspaceId));
      });
    },
  };
}
