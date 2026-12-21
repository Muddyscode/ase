/**
 * Builds the app from the environment: the database only if APP_DATABASE_URL
 * is set; Claude only if ANTHROPIC_API_KEY is set (otherwise every intent
 * check is review, ADR 0007); the FX rate from the mock (ADR 0008).
 */
import {
  claudeIntentChecker,
  mockFxProvider,
  parseNairaPerDollar,
  postgresDatabase,
} from "@ase/adapters";
import type { Hono } from "hono";
import { createApp } from "./create-app.js";
import { buildDeps } from "./deps.js";

export function appFromEnv(env: NodeJS.ProcessEnv = process.env): Hono {
  const url = env["APP_DATABASE_URL"];
  if (url === undefined || url === "") return createApp(undefined);
  const checker = claudeIntentChecker({ apiKey: env["ANTHROPIC_API_KEY"] ?? null });
  // Sandbox only: a fixed rate, N1,600.00 unless MOCK_FX_NGN_PER_USD says otherwise (ADR 0008, A2).
  const rateText = env["MOCK_FX_NGN_PER_USD"];
  const fx = mockFxProvider(
    rateText === undefined || rateText === "" ? {} : { rateMicro: parseNairaPerDollar(rateText) },
  );
  const tickSecret = env["WORKER_TICK_SECRET"] ?? "";
  const siteKey = env["SITE_FORWARD_KEY"] ?? "";
  return createApp(
    buildDeps(postgresDatabase(url), { checker, fx, env }),
    tickSecret === "" ? null : tickSecret,
    siteKey === "" ? null : siteKey,
  );
}
