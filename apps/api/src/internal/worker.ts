/**
 * POST /internal/worker/tick (ADR 0010, 2.8): one bounded run of the worker,
 * called by pg_cron every minute. Guarded by a shared secret, compared in
 * constant time over fixed-length digests so neither its value nor its
 * length leaks through timing.
 */
import { tickWorker } from "@ase/application";
import { Hono } from "hono";
import type { ApiDeps } from "../deps.js";
import { fail } from "../http.js";
import { sameSecret } from "../same-secret.js";

/**
 * The whole tick stays under pg_net's 30 s wait (db/ops/worker-tick.sql).
 * Papers are read only when this much time is left after everything else,
 * and each round gets at most PAPER_ROUND_MS (unit 30, decision 3).
 */
export const TICK_END_MS = 26_000;
export const PAPER_MIN_MS = 10_000;
export const PAPER_ROUND_MS = 20_000;

export function workerRoutes(deps: ApiDeps, tickSecret: string | null): Hono {
  const app = new Hono();
  app.post("/tick", async (c) => {
    const started = Date.now();
    const auth = c.req.header("authorization") ?? "";
    const given = auth.startsWith("Bearer ") ? auth.slice("Bearer ".length) : "";
    // No secret configured: the route is shut, never open.
    if (tickSecret === null || tickSecret.length < 32 || !sameSecret(given, tickSecret)) {
      return fail(c, 401, "unauthorized", "Not allowed.");
    }
    // First, so an intent that expires now is sealed in this same tick.
    const expiry = await deps.member.expireHeld();
    // Before the jobs, so a repeating payment made now is paid in this same tick.
    const repeating = await deps.repeating.run();
    // The same for supplier bills (ADR 0021). A failure here must not stop the
    // payments people already approved.
    const suppliers = await deps.suppliers.run().catch((error: unknown) => {
      console.error(
        JSON.stringify({
          event: "suppliers_failed",
          error: error instanceof Error ? error.message : String(error),
        }),
      );
      return { looked: 0, submitted: 0, told: 0, made: 0, errors: 1 };
    });
    const report = await tickWorker(deps.execution);
    // Webhooks last: a job run above may have just settled a payment.
    const hooks = (await deps.webhooks.deliver?.()) ?? { delivered: 0, failed: 0 };
    // Papers last: the slowest work, and nothing else waits on it.
    const left = TICK_END_MS - (Date.now() - started);
    const papers =
      deps.papers.read !== null && left >= PAPER_MIN_MS
        ? await deps.papers.read(Math.min(left, PAPER_ROUND_MS))
        : { read: 0, failed: 0, skipped: 0, retrying: 0 };
    const failed = report.jobs.filter((j) => j.kind !== "done");
    for (const j of failed) console.error(JSON.stringify({ event: "job_failed", ...j }));
    return c.json({
      matched: report.matched,
      unmatched: report.unmatched,
      jobs: report.jobs.length,
      failed: failed.length,
      expired: expiry.expired,
      repeatingLooked: repeating.looked,
      repeatingPaid: repeating.paid,
      repeatingFailed: repeating.failed,
      repeatingReminded: repeating.reminded,
      repeatingErrors: repeating.errors,
      suppliersLooked: suppliers.looked,
      suppliersSubmitted: suppliers.submitted,
      suppliersTold: suppliers.told,
      suppliersMade: suppliers.made,
      suppliersErrors: suppliers.errors,
      webhooksDelivered: hooks.delivered,
      webhooksFailed: hooks.failed,
      papersRead: papers.read,
      papersFailed: papers.failed,
      papersSkipped: papers.skipped,
      papersRetrying: papers.retrying,
    });
  });
  return app;
}
