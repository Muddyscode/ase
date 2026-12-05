/** AgentDirectory over migration 0009's app.authenticate_agent. */
import type { AgentDirectory } from "@ase/application";
import { AgentId, WorkspaceId } from "@ase/domain";
import type { Database } from "./sql";

interface Row {
  agent_id: string;
  workspace_id: string;
  api_key_hash: string;
  status: "active" | "paused";
}

export function postgresAgentDirectory(db: Database): AgentDirectory {
  return {
    async findByKeyPrefix(prefix) {
      const rows = await db.query<Row>("select * from app.authenticate_agent($1)", [prefix]);
      const row = rows[0];
      if (row === undefined) return null;
      return {
        agentId: AgentId(row.agent_id),
        workspaceId: WorkspaceId(row.workspace_id),
        apiKeyHash: row.api_key_hash,
        status: row.status,
      };
    },
  };
}
