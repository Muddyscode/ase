/**
 * Typed balances over Postgres (migration 0041). The API connects as
 * ase_app, which RLS keeps to one workspace; 0041's trigger refuses a
 * balance typed by a developer or an outsider, and nothing is ever changed
 * or removed: a new figure is a new row.
 */
import type {
  BalanceCurrency,
  BalancesStore,
  BalancesTransaction,
  RecentSpend,
  TypedBalanceRecord,
} from "@ase/application";
import { approvalsScope } from "./approvals-store";
import { ms, toInstant } from "./intent-store";
import type { Database, Sql } from "./sql";

interface BalanceRow {
  currency: BalanceCurrency;
  amount_minor: string;
  typed_by: string;
  name: string | null;
  created_at: string;
}

const record = (r: BalanceRow): TypedBalanceRecord => ({
  currency: r.currency,
  amountMinor: BigInt(r.amount_minor),
  typedBy: r.typed_by,
  typedByName: r.name,
  typedAt: toInstant(r.created_at),
});

function transaction(sql: Sql, workspaceId: string): BalancesTransaction {
  return {
    async latest() {
      const rows = await sql.query<BalanceRow>(
        `with people as (select * from app.workspace_people()),
              newest as (
                select distinct on (b.currency) b.*
                from public.typed_balances b
                where b.workspace_id = $1
                order by b.currency, b.created_at desc, b.id desc)
         select n.currency, n.amount_minor::text, n.typed_by::text, p.name,
                ${ms("n.created_at")} as created_at
         from newest n left join people p on p.user_id = n.typed_by
         order by array_position(array['NGN', 'USD'], n.currency)`,
        [workspaceId],
      );
      return rows.map(record);
    },

    async recentSpend(now, days) {
      // The window is the last `days` days, or the workspace's whole life
      // when it is younger, so a new workspace's pace isn't diluted by days
      // it didn't exist. At least one day, so nothing divides by zero.
      const rows = await sql.query<{ currency: BalanceCurrency; paid: string; days: number }>(
        `with w as (
           select greatest(1, least($3::int,
                    ceil(extract(epoch from (to_timestamp($2::double precision / 1000)
                                             - ws.created_at)) / 86400)::int)) as days
           from public.workspaces ws where ws.id = $1),
         c(currency) as (values ('NGN'), ('USD'))
         select c.currency, coalesce(sum(i.amount_minor), 0)::text as paid, w.days
         from c cross join w
         left join public.spend_intents i
           on i.workspace_id = $1 and i.currency = c.currency and i.status = 'settled'
          and i.settled_at > to_timestamp($2::double precision / 1000) - make_interval(days => w.days)
          and i.settled_at <= to_timestamp($2::double precision / 1000)
         group by c.currency, w.days`,
        [workspaceId, Number(now), days],
      );
      return rows.map((r): RecentSpend => ({
        currency: r.currency,
        paidMinor: BigInt(r.paid),
        days: r.days,
      }));
    },

    async type(userId, currency, amountMinor) {
      const inserted = await sql.query<{ id: string }>(
        `insert into public.typed_balances (workspace_id, currency, amount_minor, typed_by)
         values ($1, $2, $3::bigint, $4) returning id`,
        [workspaceId, currency, amountMinor.toString(), userId],
      );
      const rows = await sql.query<BalanceRow>(
        `with people as (select * from app.workspace_people())
         select b.currency, b.amount_minor::text, b.typed_by::text, p.name,
                ${ms("b.created_at")} as created_at
         from public.typed_balances b left join people p on p.user_id = b.typed_by
         where b.workspace_id = $1 and b.id = $2`,
        [workspaceId, inserted[0]!.id],
      );
      return record(rows[0]!);
    },
  };
}

export function postgresBalancesStore(db: Database): BalancesStore {
  return {
    inWorkspace(workspaceId, fn) {
      return db.transaction(async (sql) => {
        await approvalsScope(sql, workspaceId);
        return fn(transaction(sql, workspaceId));
      });
    },
  };
}
