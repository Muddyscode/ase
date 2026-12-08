/**
 * Builds the API for Vercel with the Build Output API (version 3), so Vercel
 * deploys our JavaScript as is and never type-checks with its own settings
 * (ADR 0010, section 2.0, Q7). `pnpm run build` type-checks first, with our
 * own tsconfig.
 *
 * Output:
 *   .vercel/output/config.json                       every path goes to the function
 *   .vercel/output/functions/index.func/index.mjs    one bundled file
 *   .vercel/output/functions/index.func/.vc-config.json
 */
import { build } from "esbuild";
import { mkdir, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const out = join(root, ".vercel", "output");
const func = join(out, "functions", "index.func");

await rm(out, { recursive: true, force: true });
await mkdir(func, { recursive: true });

const result = await build({
  entryPoints: [join(root, "src", "vercel-entry.ts")],
  outfile: join(func, "index.mjs"),
  bundle: true,
  platform: "node",
  format: "esm",
  target: "node24",
  // Some bundled CommonJS code calls require() for Node built-ins.
  banner: {
    js: "import { createRequire as __aseCreateRequire } from 'node:module'; const require = __aseCreateRequire(import.meta.url);",
  },
  sourcemap: true,
  legalComments: "none",
  metafile: true,
  logLevel: "warning",
});

await writeFile(
  join(func, ".vc-config.json"),
  JSON.stringify(
    {
      runtime: "nodejs24.x",
      handler: "index.mjs",
      launcherType: "Nodejs",
      shouldAddHelpers: false,
      shouldAddSourcemapSupport: true,
    },
    null,
    2,
  ),
);

await writeFile(
  join(out, "config.json"),
  JSON.stringify({ version: 3, routes: [{ src: "/(.*)", dest: "/index" }] }, null, 2),
);

const bytes = Object.values(result.metafile.outputs).find((o) => o.entryPoint)?.bytes ?? 0;
console.log(`built .vercel/output (function ${(bytes / 1024).toFixed(0)} KiB)`);
