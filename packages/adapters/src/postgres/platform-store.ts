/**
 * Sandbox access, the admin console and Claude spend over migration 0019.
 * Everything here is a security definer function in app: ase_app cannot read
 * these tables, and each admin function checks the operator itself.
 */
import {
  RequestNotWaitingError,
  type AccessRequestRow,
  type AccountStore,
  type AdminStore,
  type AgentKeyStore,
  type ClaudeMeter,
  type QueueItem,
  type RequestStatus,
  type SandboxRow,
  type SandboxStatus,
  type SandboxStore,
} from "@ase/application";
import { AgentId, WorkspaceId, type Instant } from "@ase/domain";
import { claudeCostMicroUsd } from "../claude/pricing";
import { at, ms, toInstant } from "./intent-store";
import type { Database } from "./sql";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const isUuid = (s: string): boolean => UUID.test(s);
const num = (v: unknown): number => Number(v);
const when = (v: string | null): Instant | null => (v === null ? null : toInstant(v));

/** Postgres error code, whatever the driver (postgres.js and PGlite both set `code`). */
const codeOf = (error: unknown): string | null => {
  const code = (error as { code?: unknown } | null)?.code;
  return typeof code === "string" ? code : null;
};
const messageOf = (error: unknown): string =>
  error instanceof Error ? error.message : String(error);

export function postgresAccountStore(db: Database): AccountStore {
  return {
    async seePerson(identity) {
      if (!isUuid(identity.userId)) return;
      await db.query("select app.see_person($1::uuid, $2)", [identity.userId, identity.email]);
    },
    async isOperator(userId) {
      if (!isUuid(userId)) return false;
      const rows = await db.query<{ ok: boolean }>("select app.is_operator($1::uuid) as ok", [
        userId,
      ]);
      return rows[0]?.ok === true;
    },
    async latestRequest(userId) {
      if (!isUuid(userId)) return null;
      const rows = await db.query<{
        id: string;
        status: RequestStatus;
        created_at: string;
        decided_at: string | null;
        workspace_id: string | null;
      }>(
        `select id, status, ${ms("created_at")} as created_at, ${ms("decided_at")} as decided_at,
                workspace_id
         from app.latest_access_request($1::uuid)`,
        [userId],
      );
      const r = rows[0];
      return r === undefined ? null : toRequest(r);
    },
    async insertRequest(identity, request) {
      try {
        const rows = await db.query<{ id: string; status: RequestStatus; created_at: string }>(
          `select id, status, ${ms("created_at")} as created_at
           from app.insert_access_request($1::uuid, $2, $3, $4, $5)`,
          [
            identity.userId,
            identity.email ?? "",
            request.name,
            request.building,
            request.company ?? "",
          ],
        );
        const r = rows[0];
        if (r === undefined) return null;
        return toRequest({ ...r, decided_at: null, workspace_id: null });
      } catch (error) {
        if (codeOf(error) === "23505") return null;
        throw error;
      }
    },
  };
}

function toRequest(r: {
  id: string;
  status: RequestStatus;
  created_at: string;
  decided_at: string | null;
  workspace_id: string | null;
}): AccessRequestRow {
  return {
    id: r.id,
    status: r.status,
    createdAt: toInstant(r.created_at),
    decidedAt: when(r.decided_at),
    workspaceId: r.workspace_id === null ? null : WorkspaceId(r.workspace_id),
  };
}

export function postgresAdminStore(db: Database): AdminStore {
  return {
    async overview(operator, dayStart, monthStart) {
      const rows = await db.query<Record<string, unknown>>(
        `select * from app.admin_overview($1::uuid, ${at("$2")}, ${at("$3")})`,
        [operator, String(dayStart), String(monthStart)],
      );
      const r = rows[0] ?? {};
      return {
        signedIn: num(r["signed_in"]),
        requests: num(r["requests"]),
        pending: num(r["pending"]),
        approved: num(r["approved"]),
        rejected: num(r["rejected"]),
        sandboxes: num(r["sandboxes"]),
        paused: num(r["paused"]),
        callsToday: num(r["calls_today"]),
        callsMonth: num(r["calls_month"]),
        inputTokensMonth: num(r["input_tokens_month"]),
        outputTokensMonth: num(r["output_tokens_month"]),
        costMonthMicroUsd: num(r["cost_month_micro_usd"]),
        sandboxCostMonthMicroUsd: num(r["sandbox_cost_month_micro_usd"]),
        limitMicroUsd: num(r["limit_micro_usd"]),
        checksEnabled: r["checks_enabled"] === true,
      };
    },
    async requests(operator, status, limit) {
      const rows = await db.query<{
        id: string;
        email: string | null;
        name: string;
        building: string;
        company: string | null;
        status: RequestStatus;
        note: string | null;
        workspace_id: string | null;
        created_at: string;
        decided_at: string | null;
      }>(
        `select id, email, name, building, company, status, note, workspace_id,
                ${ms("created_at")} as created_at, ${ms("decided_at")} as decided_at
         from app.admin_requests($1::uuid, $2, $3::integer)`,
        [operator, status, limit],
      );
      return rows.map((r): QueueItem => ({
        id: r.id,
        email: r.email,
        name: r.name,
        building: r.building,
        company: r.company,
        status: r.status,
        note: r.note,
        workspaceId: r.workspace_id === null ? null : WorkspaceId(r.workspace_id),
        createdAt: toInstant(r.created_at),
        decidedAt: when(r.decided_at),
      }));
    },
    async sandboxes(operator, dayStart, monthStart) {
      const rows = await db.query<{
        workspace_id: string;
        name: string;
        owner_email: string | null;
        created_at: string;
        sandbox_status: SandboxStatus;
        daily_intent_limit: number;
        intents_today: unknown;
        intents_month: unknown;
        claude_calls_month: unknown;
        cost_month_micro_usd: unknown;
        last_activity_at: string | null;
      }>(
        `select workspace_id, name, owner_email, ${ms("created_at")} as created_at, sandbox_status,
                daily_intent_limit, intents_today, intents_month, claude_calls_month,
                cost_month_micro_usd, ${ms("last_activity_at")} as last_activity_at
         from app.admin_sandboxes($1::uuid, ${at("$2")}, ${at("$3")})`,
        [operator, String(dayStart), String(monthStart)],
      );
      return rows.map((r): SandboxRow => ({
        workspaceId: WorkspaceId(r.workspace_id),
        name: r.name,
        ownerEmail: r.owner_email,
        createdAt: toInstant(r.created_at),
        status: r.sandbox_status,
        dailyLimit: num(r.daily_intent_limit),
        intentsToday: num(r.intents_today),
        intentsMonth: num(r.intents_month),
        claudeCallsMonth: num(r.claude_calls_month),
        costMonthMicroUsd: num(r.cost_month_micro_usd),
        lastActivityAt: when(r.last_activity_at),
      }));
    },
    async approve(operator, requestId, key) {
      try {
        const rows = await db.query<{ workspace_id: string; created: boolean }>(
          "select workspace_id, created from app.admin_approve_request($1::uuid, $2::uuid, $3, $4)",
          [operator, requestId, key.hash, key.prefix],
        );
        const r = rows[0];
        return r === undefined
          ? null
          : { workspaceId: WorkspaceId(r.workspace_id), created: r.created };
      } catch (error) {
        const message = messageOf(error);
        if (codeOf(error) === "P0001" && /request is|already a member/.test(message)) {
          throw new RequestNotWaitingError(
            message.includes("member")
              ? "This person already belongs to a workspace."
              : `This request was already ${message.replace(/^.*request is /, "")}.`,
          );
        }
        throw error;
      }
    },
    async reject(operator, requestId, note) {
      const rows = await db.query<{ ok: boolean }>(
        "select app.admin_reject_request($1::uuid, $2::uuid, $3) as ok",
        [operator, requestId, note ?? ""],
      );
      return rows[0]?.ok === true;
    },
    async updateSandbox(operator, workspaceId, action, limit) {
      const rows = await db.query<{ ok: boolean }>(
        "select app.admin_update_sandbox($1::uuid, $2::uuid, $3, $4::integer) as ok",
        [operator, workspaceId, action, limit],
      );
      return rows[0]?.ok === true;
    },
    async updateSettings(operator, limitMicroUsd, checksEnabled) {
      const rows = await db.query<{ limit_micro_usd: unknown; checks_enabled: boolean }>(
        "select * from app.admin_update_settings($1::uuid, $2::bigint, $3::boolean)",
        [operator, limitMicroUsd === null ? null : String(limitMicroUsd), checksEnabled],
      );
      const r = rows[0];
      return { limitMicroUsd: num(r?.limit_micro_usd), checksEnabled: r?.checks_enabled === true };
    },
  };
}

export function postgresAgentKeyStore(db: Database): AgentKeyStore {
  return {
    async agents(workspaceId) {
      const rows = await db.transaction(async (tx) => {
        await tx.query("select set_config('app.workspace_id', $1, true)", [workspaceId]);
        // The payments desk (0028) is the only agent without a key, so it is
        // left out by its missing key. Reading is_desk instead would break on
        // a database that does not have 0028 yet.
        return tx.query<{
          id: string;
          name: string;
          status: "active" | "paused";
          key_prefix: string;
          key_created_at: string;
        }>(
          `select id, name, status, key_prefix, ${ms("key_created_at")} as key_created_at
           from public.agents where workspace_id = $1::uuid and key_prefix is not null
           order by created_at, id`,
          [workspaceId],
        );
      });
      return rows.map((r) => ({
        id: AgentId(r.id),
        name: r.name,
        status: r.status,
        keyPrefix: r.key_prefix,
        keyCreatedAt: toInstant(r.key_created_at),
      }));
    },
    async replaceKey(userId, agentId, key) {
      if (!isUuid(userId) || !isUuid(agentId)) return null;
      const rows = await db.query<{ key_created_at: string }>(
        `select ${ms("key_created_at")} as key_created_at
         from app.replace_agent_key($1::uuid, $2::uuid, $3, $4)`,
        [userId, agentId, key.hash, key.prefix],
      );
      const r = rows[0];
      return r === undefined ? null : { keyCreatedAt: toInstant(r.key_created_at) };
    },
  };
}

export function postgresSandboxStore(db: Database): SandboxStore {
  return {
    async state(workspaceId, dayStart) {
      const rows = await db.query<{
        kind: "live" | "sandbox";
        sandbox_status: SandboxStatus | null;
        daily_intent_limit: number | null;
        intents_today: unknown;
      }>(`select * from app.sandbox_gate($1::uuid, ${at("$2")})`, [workspaceId, String(dayStart)]);
      const r = rows[0];
      if (r === undefined) return null;
      return {
        kind: r.kind,
        status: r.sandbox_status,
        dailyLimit: r.daily_intent_limit === null ? null : num(r.daily_intent_limit),
        intentsToday: num(r.intents_today),
      };
    },
  };
}

export function postgresClaudeMeter(db: Database): ClaudeMeter {
  return {
    async allowed(workspaceId, monthStart) {
      const rows = await db.query<{ ok: boolean }>(
        `select app.claude_allowed($1::uuid, ${at("$2")}) as ok`,
        [workspaceId, String(monthStart)],
      );
      return rows[0]?.ok !== false;
    },
    async record(workspaceId, usage, ok) {
      await db.query(
        "select app.record_claude_call($1::uuid, $2, $3::integer, $4::integer, $5::bigint, $6)",
        [
          workspaceId,
          usage.model,
          usage.inputTokens,
          usage.outputTokens,
          String(claudeCostMicroUsd(usage.model, usage.inputTokens, usage.outputTokens)),
          ok,
        ],
      );
    },
  };
}
