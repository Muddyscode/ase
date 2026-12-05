/**
 * Builds the app from the environment: the database only if APP_DATABASE_URL
 * is set; Claude only if ANTHROPIC_API_KEY is set (otherwise every intent
 * check is review, ADR 0007).
 */
import { claudeIntentChecker, postgresDatabase } from "@ase/adapters";
import type { Hono } from "hono";
import { createApp } from "./create-app.js";
import { buildDeps } from "./deps.js";

export function appFromEnv(env: NodeJS.ProcessEnv = process.env): Hono {
  const url = env["APP_DATABASE_URL"];
  if (url === undefined || url === "") return createApp(undefined);
  const checker = claudeIntentChecker({ apiKey: env["ANTHROPIC_API_KEY"] ?? null });
  return createApp(buildDeps(postgresDatabase(url), { checker }));
}
