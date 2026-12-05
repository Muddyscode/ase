import { randomUUID } from "node:crypto";
import type { HealthResponse } from "@ase/contracts";
import { Hono } from "hono";
import type { ApiDeps } from "./deps.js";
import { fail } from "./http.js";
import { intentRoutes } from "./v1/intents.js";

/**
 * Builds the HTTP app without starting a server, so tests can call it
 * directly with app.request() and no network port is opened.
 *
 * Without deps (no database configured), /v1 answers 503 rather than
 * pretending; /health still answers.
 */
export function createApp(deps?: ApiDeps): Hono {
  const app = new Hono();

  app.get("/health", (c) => c.json<HealthResponse>({ ok: true }));

  if (deps === undefined) {
    app.all("/v1/*", (c) => fail(c, 503, "unavailable", "The API has no database configured."));
  } else {
    app.route("/v1/intents", intentRoutes(deps));
  }

  app.notFound((c) => fail(c, 404, "not_found", "No such route."));

  app.onError((error, c) => {
    // The client learns only an id; the details stay in our logs.
    const requestId = randomUUID();
    console.error(`[${requestId}]`, error);
    return fail(c, 500, "internal", "Something went wrong on our side.", { requestId });
  });

  return app;
}
