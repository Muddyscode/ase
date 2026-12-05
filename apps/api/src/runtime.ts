/** Builds the app from the environment: the database only if APP_DATABASE_URL is set. */
import { postgresDatabase } from "@ase/adapters";
import type { Hono } from "hono";
import { createApp } from "./create-app.js";
import { buildDeps } from "./deps.js";

export function appFromEnv(env: NodeJS.ProcessEnv = process.env): Hono {
  const url = env["APP_DATABASE_URL"];
  return createApp(url === undefined || url === "" ? undefined : buildDeps(postgresDatabase(url)));
}
