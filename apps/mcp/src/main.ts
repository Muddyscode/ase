/**
 * The stdio entry point, started by Claude Desktop (ADR 0012, 2.3).
 *
 * stdout is the protocol channel to Claude: nothing else may be written to
 * it, so every log line goes to stderr.
 */
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { createAseMcpServer } from "./server.js";

const apiUrl = process.env["ASE_API_URL"] ?? "http://localhost:3001";
const agentKey = process.env["ASE_AGENT_KEY"] ?? "";
if (!/^ase_sk_[A-Za-z0-9]{12}_[A-Za-z0-9]{1,64}$/.test(agentKey)) {
  console.error("ase-mcp: set ASE_AGENT_KEY to the agent key from pnpm dev:seed.");
  process.exit(1);
}

const server = createAseMcpServer({ apiUrl, agentKey });
await server.connect(new StdioServerTransport());
console.error(`ase-mcp: ready, talking to ${apiUrl}`);
