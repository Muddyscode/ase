/**
 * pnpm --filter @ase/web e2e:build
 *
 * Builds the site with the end-to-end test's throwaway settings. A script
 * rather than `NAME=value next build` in package.json, because that syntax
 * works in Linux and macOS shells but not in Windows cmd.
 *
 * Keep these three values the same as `webEnv` in e2e/env.ts. If they drift,
 * the sign-in cookie name no longer matches and the e2e tests fail loudly.
 */
import { spawnSync } from "node:child_process";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const nextBin = require.resolve("next/dist/bin/next");

const result = spawnSync(process.execPath, [nextBin, "build"], {
  stdio: "inherit",
  env: {
    ...process.env,
    NEXT_PUBLIC_SUPABASE_URL: "https://e2elocalonly.supabase.co",
    NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: "sb_publishable_e2e_local_only",
    ASE_API_URL: "http://127.0.0.1:3101",
  },
});
process.exit(result.status ?? 1);
