/**
 * A person's notices over Postgres (ADR 0018, 4.7; migrations 0025, 0032).
 * The API connects as ase_app, which RLS keeps to one workspace; every query
 * here also names the person, so nobody reads or marks another's notices.
 */
import {
  NOTICE_KINDS,
  type NoticeKind,
  type NoticePreferences,
  type NoticeRecord,
  type NoticesStore,
  type NoticesTransaction,
} from "@ase/application";
import { approvalsScope } from "./approvals-store";
import { at, ms, toInstant } from "./intent-store";
import type { Database, Sql } from "./sql";

interface NoticeRow {
  id: string;
  kind: string;
  title: string;
  body: string;
  intent_id: string | null;
  repeating_id: string | null;
  supplier_id: string | null;
  bill_id: string | null;
  created_at: string;
  read_at: string | null;
}

interface PreferencesRow {
  approvals_waiting: boolean;
  daily_summary: boolean;
  payment_problems: boolean;
  product_news: boolean;
  repeating_payments: boolean;
}

const isKind = (k: string): k is NoticeKind => (NOTICE_KINDS as readonly string[]).includes(k);

const record = (r: NoticeRow): NoticeRecord => {
  if (!isKind(r.kind)) throw new Error(`notice ${r.id} has an unknown kind`);
  return {
    id: r.id,
    kind: r.kind,
    title: r.title,
    body: r.body,
    intentId: r.intent_id,
    repeatingId: r.repeating_id,
    supplierId: r.supplier_id,
    billId: r.bill_id,
    createdAt: toInstant(r.created_at),
    readAt: r.read_at === null ? null : toInstant(r.read_at),
  };
};

const prefs = (r: PreferencesRow): NoticePreferences => ({
  approvalsWaiting: r.approvals_waiting,
  dailySummary: r.daily_summary,
  paymentProblems: r.payment_problems,
  productNews: r.product_news,
  repeatingPayments: r.repeating_payments,
});

const PREFERENCE_COLUMNS =
  "approvals_waiting, daily_summary, payment_problems, product_news, repeating_payments";

function transaction(sql: Sql, workspaceId: string): NoticesTransaction {
  return {
    async list(userId, before, limit) {
      // Ordered and compared at millisecond precision, the precision the
      // cursor travels in, so a page never skips or repeats a notice.
      const created = "date_trunc('milliseconds', n.created_at)";
      const rows = await sql.query<NoticeRow>(
        `select n.id, n.kind, n.title, n.body, n.intent_id, n.repeating_id,
                n.supplier_id, n.bill_id,
                ${ms("n.created_at")} as created_at,
                case when n.read_at is null then null else ${ms("n.read_at")} end as read_at
         from public.notifications n
         where n.workspace_id = $1 and n.user_id = $2
           and ($3::text is null
                or (${created}, n.id) < (${at("$3")}, $4::uuid))
         order by ${created} desc, n.id desc
         limit $5`,
        [
          workspaceId,
          userId,
          before === null ? null : String(before.createdAt),
          before?.id ?? null,
          limit,
        ],
      );
      return rows.map(record);
    },

    async unread(userId) {
      const rows = await sql.query<{ n: string }>(
        `select count(*)::text as n from public.notifications
         where workspace_id = $1 and user_id = $2 and read_at is null`,
        [workspaceId, userId],
      );
      return Number(rows[0]?.n ?? 0);
    },

    async markRead(userId, ids) {
      // 0025's trigger sets the time; any non-null value marks it.
      const rows = await sql.query<{ id: string }>(
        `update public.notifications set read_at = now()
         where workspace_id = $1 and user_id = $2 and read_at is null
           and ($3::uuid[] is null or id = any($3::uuid[]))
         returning id`,
        [workspaceId, userId, ids === null ? null : [...ids]],
      );
      return rows.length;
    },

    async preferences(userId) {
      const rows = await sql.query<PreferencesRow>(
        `select ${PREFERENCE_COLUMNS} from public.notification_preferences
         where workspace_id = $1 and user_id = $2`,
        [workspaceId, userId],
      );
      return rows[0] === undefined ? null : prefs(rows[0]);
    },

    async savePreferences(userId, next) {
      const rows = await sql.query<PreferencesRow>(
        `insert into public.notification_preferences
           (workspace_id, user_id, ${PREFERENCE_COLUMNS})
         values ($1, $2, $3, $4, $5, $6, $7)
         on conflict (workspace_id, user_id) do update set
           approvals_waiting = excluded.approvals_waiting,
           daily_summary = excluded.daily_summary,
           payment_problems = excluded.payment_problems,
           product_news = excluded.product_news,
           repeating_payments = excluded.repeating_payments
         returning ${PREFERENCE_COLUMNS}`,
        [
          workspaceId,
          userId,
          next.approvalsWaiting,
          next.dailySummary,
          next.paymentProblems,
          next.productNews,
          next.repeatingPayments,
        ],
      );
      return prefs(rows[0] as PreferencesRow);
    },
  };
}

export function postgresNoticesStore(db: Database): NoticesStore {
  return {
    inWorkspace(workspaceId, fn) {
      return db.transaction(async (sql) => {
        await approvalsScope(sql, workspaceId);
        return fn(transaction(sql, workspaceId));
      });
    },
  };
}
