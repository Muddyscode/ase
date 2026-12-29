import { randomUUID } from "node:crypto";
import type { HealthResponse } from "@ase/contracts";
import { Hono } from "hono";
import type { ApiDeps } from "./deps.js";
import { fail } from "./http.js";
import { mountMcp } from "./mcp.js";
import { mountOAuth, oauthConsentRoutes } from "./oauth.js";
import { requestLogger } from "./request-log.js";
import { workerRoutes } from "./internal/worker.js";
import { accountRoutes } from "./v1/account.js";
import { adminRoutes } from "./v1/admin.js";
import { consoleRoutes } from "./v1/console.js";
import { agentRoutes } from "./v1/agent.js";
import { intentRoutes } from "./v1/intents.js";
import { memberRoutes } from "./v1/member.js";
import { receiptRoutes } from "./v1/receipts.js";
import { webhookRoutes } from "./v1/webhooks.js";
import { approvalsRoutes } from "./v1/approvals.js";
import { paymentsRoutes } from "./v1/payments.js";
import { billingRoutes } from "./v1/billing.js";
import { developersRoutes, publicDevelopersRoutes } from "./v1/developers.js";
import { documentsRoutes } from "./v1/documents.js";
import { webhookEndpointRoutes } from "./v1/webhook-endpoints.js";
import { balancesRoutes } from "./v1/balances.js";
import { noticesRoutes } from "./v1/notices.js";
import { payeesRoutes } from "./v1/payees.js";
import { suppliersRoutes } from "./v1/suppliers.js";
import { repeatingRoutes } from "./v1/repeating.js";
import { rulesRoutes } from "./v1/rules.js";
import { acceptRoutes, teamRoutes } from "./v1/team.js";
import { meRoutes, workspaceRoutes } from "./v1/workspace.js";

/** lock_not_available, query_canceled, too_many_connections. */
const RETRYABLE_PG_CODES = new Set(["55P03", "57014", "53300"]);

/** undefined_function, undefined_table, undefined_column. */
const MISSING_SCHEMA_PG_CODES = new Set(["42883", "42P01", "42703"]);

/** The SQLSTATE on a Postgres error from postgres.js or PGlite, else "". */
function pgCode(error: unknown): string {
  const code = (error as { code?: unknown }).code;
  return typeof code === "string" ? code : "";
}

/**
 * Builds the HTTP app without starting a server, so tests can call it
 * directly with app.request() and no network port is opened.
 *
 * Without deps (no database configured), /v1 and /internal answer 503
 * rather than pretending; /health still answers. Without a tick secret the
 * worker route refuses every call.
 */
export function createApp(
  deps?: ApiDeps,
  tickSecret: string | null = null,
  /** Lets the website name its visitor on the public form (unit 51). */
  siteKey: string | null = null,
): Hono {
  const app = new Hono();

  app.get("/health", (c) => c.json<HealthResponse>({ ok: true }));

  if (deps === undefined) {
    const none = "The API has no database configured.";
    app.all("/v1/*", (c) => fail(c, 503, "unavailable", none));
    app.all("/internal/*", (c) => fail(c, 503, "unavailable", none));
  } else {
    // First, so it sees every /v1 answer, errors included.
    app.use("/v1/*", requestLogger(deps.requestLog));
    app.route("/v1/intents", intentRoutes(deps));
    app.route("/v1/receipts", receiptRoutes(deps));
    app.route("/v1/webhooks", webhookRoutes(deps));
    app.route("/v1/member", memberRoutes(deps));
    app.route("/v1/account", accountRoutes(deps));
    app.route("/v1/admin", adminRoutes(deps));
    app.route("/v1/console", consoleRoutes(deps));
    app.route("/v1", agentRoutes(deps));
    app.route("/v1", meRoutes(deps));
    app.route("/v1", workspaceRoutes(deps));
    app.route("/v1", acceptRoutes(deps));
    app.route("/v1", teamRoutes(deps));
    app.route("/v1", rulesRoutes(deps));
    app.route("/v1", approvalsRoutes(deps));
    app.route("/v1", paymentsRoutes(deps));
    app.route("/v1", payeesRoutes(deps));
    app.route("/v1", suppliersRoutes(deps));
    app.route("/v1", repeatingRoutes(deps));
    app.route("/v1", noticesRoutes(deps));
    app.route("/v1", balancesRoutes(deps));
    app.route("/v1", billingRoutes(deps));
    app.route("/v1", developersRoutes(deps));
    app.route("/v1", documentsRoutes(deps));
    app.route("/v1", webhookEndpointRoutes(deps));
    app.route("/v1/public", publicDevelopersRoutes(deps, siteKey));
    app.route("/internal/worker", workerRoutes(deps, tickSecret));
    app.route("/v1/oauth", oauthConsentRoutes(deps));
    mountOAuth(app, deps);
    // After /v1: its tools call those routes in process.
    mountMcp(app, deps);
  }

  app.notFound((c) => fail(c, 404, "not_found", "No such route."));

  app.onError((error, c) => {
    // Postgres gave up waiting (lock_timeout, statement_timeout) or the
    // pooler is full: nothing was committed, so a retry with the same
    // Idempotency-Key is safe. Say so with 503 and Retry-After.
    if (RETRYABLE_PG_CODES.has(pgCode(error))) {
      c.header("Retry-After", "1");
      return fail(c, 503, "unavailable", "Busy. Retry with the same Idempotency-Key.");
    }
    // A route whose database update is not applied yet (ADR 0018,
    // assumption 4): undefined_function, undefined_table, undefined_column.
    if (MISSING_SCHEMA_PG_CODES.has(pgCode(error))) {
      return fail(c, 503, "unavailable", "This feature needs a database update.");
    }
    // The client learns only an id; the details stay in our logs.
    const requestId = randomUUID();
    console.error(`[${requestId}]`, error);
    return fail(c, 500, "internal", "Something went wrong on our side.", { requestId });
  });

  return app;
}
