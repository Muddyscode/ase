/**
 * Builds the MCP server as one file, dist/ase-mcp.js, which Claude Desktop
 * starts with `node` (ADR 0012, 2.3). No install step on your machine.
 */
import { build } from "esbuild";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const result = await build({
  entryPoints: [join(root, "src", "main.ts")],
  outfile: join(root, "dist", "ase-mcp.js"),
  bundle: true,
  platform: "node",
  format: "esm",
  target: "node22",
  banner: {
    js: "import { createRequire as __aseCreateRequire } from 'node:module'; const require = __aseCreateRequire(import.meta.url);",
  },
  legalComments: "none",
  metafile: true,
  logLevel: "warning",
});
const bytes = Object.values(result.metafile.outputs).find((o) => o.entryPoint)?.bytes ?? 0;
console.error(`built dist/ase-mcp.js (${(bytes / 1024).toFixed(0)} KiB)`);
