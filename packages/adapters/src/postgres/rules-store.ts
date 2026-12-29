/**
 * A workspace's rules over Postgres (ADR 0018, 4.4; migrations 0004, 0007,
 * 0022). The ladder and mandates are versioned and append-only: the
 * database checks that each version is the previous plus one, so two owners
 * saving at once can't both win.
 */
import type { AgentMandates, MandateRecord, RulesStore, RulesTransaction } from "@ase/application";
import { AgentId, Money, type ApprovalLadder, type Mandate } from "@ase/domain";
import {
  LOCK_TIMEOUT_MS,
  STATEMENT_TIMEOUT_MS,
  at,
  ms,
  toInstant,
  toMandate,
  type MandateRow,
} from "./intent-store";
import type { Sql, Database } from "./sql";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

interface LadderRow {
  version: number;
  single_approver_max_minor: string;
  timezone: string;
  bank_change_hold_hours: number;
  night_starts: string;
  night_ends: string;
  created_at: string;
}

const LADDER_COLUMNS = `version, single_approver_max_minor::text, timezone, bank_change_hold_hours,
  to_char(night_starts, 'HH24:MI') as night_starts, to_char(night_ends, 'HH24:MI') as night_ends,
  ${ms("created_at")} as created_at`;

const toLadder = (r: LadderRow): ApprovalLadder => ({
  version: r.version,
  singleApproverMax: Money.of(BigInt(r.single_approver_max_minor), "NGN"),
  timezone: r.timezone,
  bankChangeHoldHours: r.bank_change_hold_hours,
  nightStarts: r.night_starts,
  nightEnds: r.night_ends,
  createdAt: toInstant(r.created_at),
});

type RecordRow = MandateRow & { allow_night: boolean; created_at: string };

const MANDATE_COLUMNS = `m.id, m.workspace_id, m.agent_id, m.version, m.purpose, m.currency, m.period,
  m.budget_minor::text as budget_minor, m.single_cap_minor::text as single_cap_minor,
  m.approval_threshold_minor::text as approval_threshold_minor,
  m.payee_rules, m.max_requests_per_hour, m.time_window,
  ${ms("m.active_from")} as active_from,
  case when m.revoked_at is null then null else ${ms("m.revoked_at")} end as revoked_at,
  m.allow_night, ${ms("m.created_at")} as created_at`;

const toRecord = (r: RecordRow): MandateRecord => ({
  mandate: toMandate(r),
  allowNight: r.allow_night,
  createdAt: toInstant(r.created_at),
});

/** Also used by the workspace store: finishing setup writes the first limits. */
export function rulesTransaction(sql: Sql, workspaceId: string): RulesTransaction {
  return {
    async ladder() {
      const rows = await sql.query<LadderRow>(
        `select ${LADDER_COLUMNS} from public.approval_ladders
         where workspace_id = $1 order by version desc limit 1`,
        [workspaceId],
      );
      if (rows[0] === undefined) throw new Error("workspace has no approval ladder");
      return toLadder(rows[0]);
    },

    async addLadder(version, settings, by) {
      const rows = await sql.query<LadderRow>(
        `insert into public.approval_ladders
           (workspace_id, version, single_approver_max_minor, timezone, bank_change_hold_hours,
            created_by)
         values ($1, $2, $3::bigint, $4, $5, $6)
         returning ${LADDER_COLUMNS}`,
        [
          workspaceId,
          version,
          String(settings.singleApproverMax.minor),
          settings.timezone,
          settings.bankChangeHoldHours,
          UUID.test(by) ? by : null,
        ],
      );
      return toLadder(rows[0]!);
    },

    async mandates() {
      const rows = await sql.query<RecordRow & { agent_name: string }>(
        `select ${MANDATE_COLUMNS}, a.name as agent_name
         from public.mandates m join public.agents a on a.id = m.agent_id
         where m.workspace_id = $1
         order by a.created_at, a.id, m.currency, m.version desc`,
        [workspaceId],
      );
      // One entry per rule set: an agent and a currency.
      const out: { agentId: AgentId; agentName: string; versions: MandateRecord[] }[] = [];
      for (const r of rows) {
        const last = out[out.length - 1];
        const record = toRecord(r);
        if (
          last !== undefined &&
          last.agentId === r.agent_id &&
          last.versions[0]?.mandate.currency === record.mandate.currency
        )
          last.versions.push(record);
        else
          out.push({
            agentId: AgentId(r.agent_id),
            agentName: r.agent_name,
            versions: [record],
          });
      }
      return out satisfies AgentMandates[];
    },

    async mandateById(id) {
      if (!UUID.test(id)) return null;
      const rows = await sql.query<RecordRow>(
        `select ${MANDATE_COLUMNS} from public.mandates m where m.workspace_id = $1 and m.id = $2`,
        [workspaceId, id],
      );
      return rows[0] === undefined ? null : toRecord(rows[0]);
    },

    async newestVersion(agentId, currency) {
      const rows = await sql.query<{ version: number | null }>(
        "select max(version) as version from public.mandates where agent_id = $1 and currency = $2",
        [agentId, currency],
      );
      return rows[0]?.version ?? 0;
    },

    async newestOverall(agentId) {
      const rows = await sql.query<{ version: number; active_from: string }>(
        `select version, ${ms("active_from")} as active_from from public.mandates
         where agent_id = $1 order by version desc limit 1`,
        [agentId],
      );
      const row = rows[0];
      return row === undefined
        ? null
        : { version: row.version, activeFrom: toInstant(row.active_from) };
    },

    async addMandate(next: Mandate, allowNight) {
      const rows = await sql.query<RecordRow>(
        `with m as (
           insert into public.mandates
             (workspace_id, agent_id, version, purpose, currency, period, budget_minor,
              single_cap_minor, approval_threshold_minor, payee_rules, max_requests_per_hour,
              time_window, active_from, allow_night)
           values ($1, $2, $3, $4, $5, $6, $7::bigint, $8::bigint, $9::bigint, $10::jsonb, $11,
                   $12::jsonb, ${at("$13")}, $14)
           returning *)
         select ${MANDATE_COLUMNS} from m`,
        [
          workspaceId,
          next.agentId,
          next.version,
          next.purpose,
          next.currency,
          next.period,
          String(next.periodBudget.minor),
          String(next.singlePaymentCap.minor),
          String(next.approvalThreshold.minor),
          JSON.stringify(next.payees),
          next.maxRequestsPerHour,
          next.timeWindow === null ? null : JSON.stringify(next.timeWindow),
          String(next.activeFrom),
          allowNight,
        ],
      );
      return toRecord(rows[0]!);
    },
  };
}

export function postgresRulesStore(db: Database): RulesStore {
  return {
    inWorkspace(workspaceId, actorUserId, fn) {
      return db.transaction(async (sql) => {
        await sql.query(
          `select set_config('app.workspace_id', $1, true),
                  set_config('app.actor_user_id', $2, true),
                  set_config('lock_timeout', '${LOCK_TIMEOUT_MS}', true),
                  set_config('statement_timeout', '${STATEMENT_TIMEOUT_MS}', true)`,
          [workspaceId, UUID.test(actorUserId) ? actorUserId : ""],
        );
        return fn(rulesTransaction(sql, workspaceId));
      });
    },
  };
}
