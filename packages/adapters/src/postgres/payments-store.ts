/**
 * Reading payments over Postgres (ADR 0018, 4.5). Same rows as the
 * approvals store (who prepared it, its price, the answers), for every
 * status. Days are turned into instants in the workspace's own time zone,
 * the one its approval ladder names (migration 0022).
 */
import type { PaymentsStore, PaymentsTransaction, StatusTotal } from "@ase/application";
import { AgentId } from "@ase/domain";
import { approvalsScope, heldRecords, SELECT_HELD, type HeldRow } from "./approvals-store";
import { at } from "./intent-store";
import type { Database, Sql } from "./sql";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Ordered and compared at millisecond precision, the precision the cursor travels in. */
const CREATED = "date_trunc('milliseconds', i.created_at)";

const TIME_ZONE = `coalesce((select l.timezone from public.approval_ladders l
  where l.workspace_id = $8 order by l.version desc limit 1), 'Africa/Lagos')`;

function transaction(sql: Sql, workspaceId: string): PaymentsTransaction {
  return {
    async list(filter, before, limit) {
      if (filter.payeeId !== null && !UUID.test(filter.payeeId)) return [];
      const rows = await sql.query<HeldRow>(
        `${SELECT_HELD}
         where ($1::text is null or i.status = $1)
           and ($2::uuid is null or coalesce(i.payee_id, i.unknown_payee_id) = $2::uuid)
           and ($3::date is null or i.created_at >= ($3::date)::timestamp at time zone ${TIME_ZONE})
           and ($4::date is null
                or i.created_at < ($4::date + 1)::timestamp at time zone ${TIME_ZONE})
           and ($5::text is null or (${CREATED}, i.id) < (${at("$5")}, $6::uuid))
           and ($9::text is null or i.currency = $9)
         order by ${CREATED} desc, i.id desc
         limit $7`,
        [
          filter.state,
          filter.payeeId,
          filter.fromDay,
          filter.toDay,
          before === null ? null : String(before.createdAt),
          before?.id ?? null,
          limit,
          workspaceId,
          filter.currency,
        ],
      );
      return heldRecords(sql, rows);
    },

    async one(id) {
      if (!UUID.test(id)) return null;
      const rows = await sql.query<HeldRow>(`${SELECT_HELD} where i.id = $1`, [id]);
      return (await heldRecords(sql, rows))[0] ?? null;
    },

    async totals(period, now, open, stopped) {
      // The window around `now`, in the workspace's own time zone. Postgres
      // starts a week on Monday.
      const bounds = await sql.query<{ from_day: string; to_day: string; tz: string }>(
        `with z as (select coalesce((select l.timezone from public.approval_ladders l
                       where l.workspace_id = $1 order by l.version desc limit 1),
                       'Africa/Lagos') as tz),
              d as (select date_trunc($2, (to_timestamp($3::double precision / 1000)
                       at time zone z.tz))::date as from_day, z.tz from z)
         select d.from_day::text as from_day,
                (d.from_day + (case when $2 = 'week' then interval '1 week'
                                    else interval '1 month' end) - interval '1 day')::date::text
                  as to_day,
                d.tz
           from d`,
        [workspaceId, period, Number(now)],
      );
      const { from_day: fromDay, to_day: toDay, tz } = bounds[0]!;
      const start = "($2::date)::timestamp at time zone $4";
      const end = "($3::date + 1)::timestamp at time zone $4";
      const NAIRA = `(case when i.currency = 'NGN' then i.amount_minor
                         else (select l.sell_minor from public.fx_quotes l
                               where l.intent_id = i.id and l.locked_at is not null
                               order by l.locked_at desc limit 1) end)`;
      const grouped = `select i.status, i.currency, count(*)::int as count,
                              sum(i.amount_minor)::text as amount,
                              coalesce(sum(${NAIRA}), 0)::text as naira,
                              (count(*) filter (where ${NAIRA} is null))::int as missing
                         from public.spend_intents i`;
      type Row = {
        status: StatusTotal["status"];
        currency: "NGN" | "USD";
        count: number;
        amount: string;
        naira: string;
        missing: number;
      };
      const toTotal = (r: Row): StatusTotal => ({
        status: r.status,
        currency: r.currency,
        count: r.count,
        amountMinor: BigInt(r.amount),
        nairaMinor: BigInt(r.naira),
        nairaMissing: r.missing,
      });
      const settled = await sql.query<Row>(
        `${grouped}
          where i.workspace_id = $1 and i.status = 'settled'
            and i.settled_at >= ${start} and i.settled_at < ${end}
          group by i.status, i.currency`,
        [workspaceId, fromDay, toDay, tz],
      );
      const now_ = await sql.query<Row>(
        `${grouped}
          where i.workspace_id = $1 and i.status = any($2::text[])
          group by i.status, i.currency`,
        [workspaceId, [...open]],
      );
      const halted = await sql.query<{ n: number }>(
        `select count(*)::int as n from public.spend_intents i
          where i.workspace_id = $1 and i.status = any($5::text[])
            and i.created_at >= ${start} and i.created_at < ${end}`,
        [workspaceId, fromDay, toDay, tz, [...stopped]],
      );
      return {
        fromDay,
        toDay,
        timezone: tz,
        settled: settled.map(toTotal),
        open: now_.map(toTotal),
        stoppedInWindow: halted[0]?.n ?? 0,
      };
    },

    async desk() {
      const rows = await sql.query<{ id: string }>(
        "select id from public.agents where workspace_id = $1 and is_desk",
        [workspaceId],
      );
      return rows[0] === undefined ? null : AgentId(rows[0].id);
    },
  };
}

export function postgresPaymentsStore(db: Database): PaymentsStore {
  return {
    inWorkspace(workspaceId, fn) {
      return db.transaction(async (sql) => {
        await approvalsScope(sql, workspaceId);
        return fn(transaction(sql, workspaceId));
      });
    },
  };
}
