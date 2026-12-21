/** AgentDirectory over migration 0027's app.authenticate_key and 0047's app.oauth_authenticate. */
import { KEY_SCOPES, type AgentDirectory, type KeyScope } from "@ase/application";
import { AgentId, WorkspaceId } from "@ase/domain";
import type { Database } from "./sql";

interface Row {
  key_id: string;
  agent_id: string;
  workspace_id: string;
  key_hash: string;
  agent_status: "active" | "paused";
  environment: "sandbox" | "live";
  scopes: string[];
  limit_per_payment_minor: string | number | bigint | null;
  limit_per_day_minor: string | number | bigint | null;
  limit_requests_per_minute: number | null;
}

const big = (v: string | number | bigint | null): bigint | null => (v === null ? null : BigInt(v));

// The table's check allows only these three; anything else is dropped, so a
// key never gains a scope the API does not know.
const isScope = (s: string): s is KeyScope => (KEY_SCOPES as readonly string[]).includes(s);

const keyOf = (row: Omit<Row, "key_hash" | "agent_id" | "workspace_id" | "agent_status">) => ({
  keyId: row.key_id,
  environment: row.environment,
  scopes: row.scopes.filter(isScope),
  limitPerPaymentMinor: big(row.limit_per_payment_minor),
  limitPerDayMinor: big(row.limit_per_day_minor),
  limitRequestsPerMinute: row.limit_requests_per_minute,
});

export function postgresAgentDirectory(db: Database): AgentDirectory {
  return {
    async findByAccessTokenHash(hash) {
      if (!/^[0-9a-f]{64}$/.test(hash)) return null;
      const rows = await db.query<Omit<Row, "key_hash">>(
        "select * from app.oauth_authenticate($1)",
        [hash],
      );
      const row = rows[0];
      if (row === undefined) return null;
      return {
        agentId: AgentId(row.agent_id),
        workspaceId: WorkspaceId(row.workspace_id),
        status: row.agent_status,
        key: keyOf(row),
      };
    },
    async findByKeyPrefix(prefix) {
      const rows = await db.query<Row>("select * from app.authenticate_key($1)", [prefix]);
      const row = rows[0];
      if (row === undefined) return null;
      return {
        agentId: AgentId(row.agent_id),
        workspaceId: WorkspaceId(row.workspace_id),
        apiKeyHash: row.key_hash,
        status: row.agent_status,
        key: {
          keyId: row.key_id,
          environment: row.environment,
          scopes: row.scopes.filter(isScope),
          limitPerPaymentMinor: big(row.limit_per_payment_minor),
          limitPerDayMinor: big(row.limit_per_day_minor),
          limitRequestsPerMinute: row.limit_requests_per_minute,
        },
      };
    },
  };
}
