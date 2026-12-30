/**
 * A person's own workspace over Postgres (ADR 0018, 4.2). Every transaction
 * sets app.workspace_id, so RLS shows one workspace, and app.actor_user_id,
 * so the activity log records who acted (ADR 0018, assumption 1).
 */
import type {
  ActivityRow,
  Audience,
  MemberRole,
  PersonDirectory,
  WorkspaceStore,
  WorkspaceTransaction,
} from "@ase/application";
import { AgentId, WorkspaceId } from "@ase/domain";
import { LOCK_TIMEOUT_MS, STATEMENT_TIMEOUT_MS, at, ms, toInstant } from "./intent-store";
import { executionTransaction } from "./execution-store";
import { rulesTransaction } from "./rules-store";
import type { Database, Sql } from "./sql";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const errorCode = (error: unknown): string | null => {
  const code = (error as { code?: unknown } | null)?.code;
  return typeof code === "string" ? code : null;
};

export function postgresPersonDirectory(db: Database): PersonDirectory {
  return {
    async memberships(userId) {
      if (!UUID.test(userId)) return [];
      const rows = await db.query<{
        workspace_id: string;
        workspace_name: string;
        role: MemberRole;
        approval_limit_minor: string | null;
      }>(
        `select workspace_id, workspace_name, role, approval_limit_minor::text
         from app.person_memberships($1::uuid)`,
        [userId],
      );
      return rows.map((r) => ({
        workspaceId: WorkspaceId(r.workspace_id),
        workspaceName: r.workspace_name,
        role: r.role,
        approvalLimitMinor: r.approval_limit_minor === null ? null : BigInt(r.approval_limit_minor),
      }));
    },
    async profile(userId) {
      if (!UUID.test(userId)) return null;
      const rows = await db.query<{ email: string | null; name: string | null }>(
        "select email, name from app.person_profile($1::uuid)",
        [userId],
      );
      const r = rows[0];
      return r === undefined ? null : { email: r.email, name: r.name };
    },
  };
}

function transaction(sql: Sql, workspaceId: string): WorkspaceTransaction {
  return {
    async info() {
      const rows = await sql.query<{
        id: string;
        name: string;
        audience: Audience | null;
        kind: "sandbox" | "live";
        onboarded_at: string | null;
        settled_live: boolean;
      }>(
        `select w.id, w.name, w.audience, w.kind,
                case when w.onboarded_at is null then null else ${ms("w.onboarded_at")} end
                  as onboarded_at,
                (w.kind = 'live' and exists (select 1 from public.spend_intents i
                  where i.workspace_id = w.id and i.status = 'settled')) as settled_live
         from public.workspaces w where w.id = $1`,
        [workspaceId],
      );
      const r = rows[0];
      if (r === undefined) throw new Error("workspace not visible in its own transaction");
      return {
        id: WorkspaceId(r.id),
        name: r.name,
        audience: r.audience,
        mode: r.kind,
        onboardedAt: r.onboarded_at === null ? null : toInstant(r.onboarded_at),
        hasSettledLive: r.settled_live,
      };
    },

    async pauseState(when) {
      const rows = await sql.query<{
        paused: boolean;
        until: string | null;
        since: string | null;
      }>(
        `select paused,
                case when paused_until is null then null else ${ms("paused_until")} end as until,
                case when paused_since is null then null else ${ms("paused_since")} end as since
         from app.pause_state($1::uuid, ${at("$2")})`,
        [workspaceId, String(when)],
      );
      const r = rows[0];
      return {
        paused: r?.paused ?? false,
        until: r?.until == null ? null : toInstant(r.until),
        since: r?.since == null ? null : toInstant(r.since),
      };
    },

    async rename(name) {
      await sql.query("update public.workspaces set name = $2 where id = $1", [workspaceId, name]);
    },

    async setAudience(audience) {
      // The trigger refuses a change after the first settled live payment.
      // A savepoint keeps the rest of the transaction usable after it.
      await sql.query("savepoint set_audience");
      try {
        await sql.query("update public.workspaces set audience = $2 where id = $1", [
          workspaceId,
          audience,
        ]);
        await sql.query("release savepoint set_audience");
        return true;
      } catch (error) {
        if (errorCode(error) !== "23514") throw error;
        await sql.query("rollback to savepoint set_audience");
        return false;
      }
    },

    async onboard(audience, answers, when) {
      await sql.query(
        `update public.workspaces
         set audience = $2, onboarding = $3::jsonb, onboarded_at = ${at("$4")}
         where id = $1 and onboarded_at is null`,
        [workspaceId, audience, JSON.stringify(answers), String(when)],
      );
    },

    async setupAgent() {
      const rows = await sql.query<{ id: string }>(
        `select id from public.agents
         where workspace_id = $1 and not is_desk and not is_supplier_agent
         order by created_at, id limit 1`,
        [workspaceId],
      );
      return rows[0] === undefined ? null : AgentId(rows[0].id);
    },

    rules: rulesTransaction(sql, workspaceId),

    wallet: executionTransaction(sql, workspaceId),

    async pause(userId, until, when) {
      await sql.query(
        `insert into public.pause_events (workspace_id, action, until, by_user, created_at)
         values ($1, 'pause', case when $2::text is null then null else ${at("$2")} end,
                 $3::uuid, ${at("$4")})`,
        [workspaceId, until === null ? null : String(until), userId, String(when)],
      );
    },

    async resume(userId, when) {
      await sql.query(
        `insert into public.pause_events (workspace_id, action, by_user, created_at)
         values ($1, 'resume', $2::uuid, ${at("$3")})`,
        [workspaceId, userId, String(when)],
      );
    },

    async activity(beforeSeq, limit) {
      const rows = await sql.query<{
        seq: string;
        at: string;
        actor_kind: "user" | "agent" | "system";
        actor_id: string | null;
        actor_name: string | null;
        action: string;
        subject_id: string | null;
        details: Record<string, unknown>;
      }>(
        `with people as (select * from app.workspace_people())
         select e.seq::text, ${ms("e.created_at")} as at, e.actor_kind, e.actor_id::text,
                case e.actor_kind
                  when 'user' then (select coalesce(p.name, p.email) from people p
                                    where p.user_id = e.actor_id)
                  when 'agent' then (select a.name from public.agents a where a.id = e.actor_id)
                end as actor_name,
                e.action, e.subject_id::text, e.details
         from public.workspace_events e
         where e.workspace_id = $1 and ($2::bigint is null or e.seq < $2::bigint)
         order by e.seq desc
         limit $3`,
        [workspaceId, beforeSeq === null ? null : beforeSeq.toString(), limit],
      );
      return rows.map((r): ActivityRow => ({
        seq: BigInt(r.seq),
        at: toInstant(r.at),
        actorKind: r.actor_kind,
        actorId: r.actor_id,
        actorName: r.actor_name,
        action: r.action,
        subjectId: r.subject_id,
        details: r.details,
      }));
    },
  };
}

export function postgresWorkspaceStore(db: Database): WorkspaceStore {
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
        return fn(transaction(sql, workspaceId));
      });
    },
  };
}
