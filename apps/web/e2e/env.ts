import { fileURLToPath } from "node:url";

/**
 * Throwaway values for the end-to-end run only. The secret signs test
 * tokens for an in-memory database that lives for one run; it protects
 * nothing, which is why it can sit in the repo.
 */
const apiPort = 3101;
const webPort = 3100;
const supabaseUrl = "https://e2elocalonly.supabase.co";

export const E2E = {
  apiPort,
  webPort,
  apiUrl: `http://127.0.0.1:${apiPort}`,
  webUrl: `http://localhost:${webPort}`,
  supabaseUrl,
  jwtSecret: "e2e-only-not-a-secret-0123456789abcdef",
  stateFile: fileURLToPath(new URL("./.state.json", import.meta.url)),
  /** Supabase's cookie name: sb-<first label of the project host>-auth-token. */
  cookieName: `sb-${new URL(supabaseUrl).hostname.split(".")[0] ?? ""}-auth-token`,
  webEnv: {
    NEXT_PUBLIC_SUPABASE_URL: supabaseUrl,
    NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: "sb_publishable_e2e_local_only",
    ASE_API_URL: `http://127.0.0.1:${apiPort}`,
  },
};
