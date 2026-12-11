import { defineConfig, devices } from "@playwright/test";
import { E2E } from "./e2e/env";

/**
 * The dashboard, end to end (ADR 0013): a throwaway API over in-memory
 * Postgres, the built Next app, and a real browser. CI runs it in its own
 * job; locally it needs about 1.5 GB of free memory, so close other servers.
 *
 * The Next app must be built first with the same NEXT_PUBLIC_* values:
 *   pnpm --filter @ase/web e2e:build
 */
export default defineConfig({
  testDir: "e2e",
  fullyParallel: false,
  workers: 1,
  retries: 0,
  timeout: 60_000,
  reporter: process.env["CI"] === undefined ? "list" : [["list"], ["github"]],
  use: {
    baseURL: E2E.webUrl,
    trace: "off",
    ...devices["Pixel 7"],
  },
  webServer: [
    {
      command: "pnpm --filter @ase/api exec tsx src/test-support/dashboard-e2e-server.ts",
      url: `${E2E.apiUrl}/health`,
      env: {
        PORT: String(E2E.apiPort),
        E2E_JWT_SECRET: E2E.jwtSecret,
        E2E_SUPABASE_URL: E2E.supabaseUrl,
        E2E_STATE_FILE: E2E.stateFile,
      },
      timeout: 120_000,
      reuseExistingServer: false,
      stdout: "pipe",
    },
    {
      command: `pnpm exec next start -p ${E2E.webPort}`,
      url: `${E2E.webUrl}/sign-in`,
      env: E2E.webEnv,
      timeout: 60_000,
      reuseExistingServer: false,
    },
  ],
});
