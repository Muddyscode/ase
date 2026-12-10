// The Àṣẹ MCP server (ADR 0012). The stdio entry point is src/main.ts.
export {
  createAseMcpServer,
  describeIntent,
  SERVER_NAME,
  SERVER_VERSION,
  type AseMcpOptions,
} from "./server.js";
export { checkEntry, type EntryCheck } from "./verify-receipt.js";
export { formatMoney, toMinor } from "./money-text.js";
