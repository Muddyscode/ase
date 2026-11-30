import type { HealthResponse } from "@ase/contracts";
import { Hono } from "hono";

/**
 * Builds the HTTP app without starting a server, so tests can call it
 * directly with app.request() and no network port is opened.
 */
export function createApp(): Hono {
  const app = new Hono();

  app.get("/health", (c) => c.json<HealthResponse>({ ok: true }));

  return app;
}
