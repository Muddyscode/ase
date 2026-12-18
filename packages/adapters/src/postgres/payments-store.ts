/**
 * Reading payments over Postgres (ADR 0018, 4.5). Same rows as the
 * approvals store (who prepared it, its price, the answers), for every
 * status. Days are turned into instants in the workspace's own time zone,
 * the one its approval ladder names (migration 0022).
 */
import type { PaymentsStore, PaymentsTransaction } from "@ase/application";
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
        ],
      );
      return heldRecords(sql, rows);
    },

    async one(id) {
      if (!UUID.test(id)) return null;
      const rows = await sql.query<HeldRow>(`${SELECT_HELD} where i.id = $1`, [id]);
      return (await heldRecords(sql, rows))[0] ?? null;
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
