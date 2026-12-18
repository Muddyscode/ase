/**
 * POST /internal/worker/tick (ADR 0010, 2.8): one bounded run of the worker,
 * called by pg_cron every minute. Guarded by a shared secret, compared in
 * constant time over fixed-length digests so neither its value nor its
 * length leaks through timing.
 */
import { createHash, timingSafeEqual } from "node:crypto";
import { tickWorker } from "@ase/application";
import { Hono } from "hono";
import type { ApiDeps } from "../deps.js";
import { fail } from "../http.js";

const digest = (text: string) => createHash("sha256").update(text, "utf8").digest();

export function sameSecret(given: string, secret: string): boolean {
  return timingSafeEqual(digest(given), digest(secret));
}

export function workerRoutes(deps: ApiDeps, tickSecret: string | null): Hono {
  const app = new Hono();
  app.post("/tick", async (c) => {
    const auth = c.req.header("authorization") ?? "";
    const given = auth.startsWith("Bearer ") ? auth.slice("Bearer ".length) : "";
    // No secret configured: the route is shut, never open.
    if (tickSecret === null || tickSecret.length < 32 || !sameSecret(given, tickSecret)) {
      return fail(c, 401, "unauthorized", "Not allowed.");
    }
    // First, so an intent that expires now is sealed in this same tick.
    const expiry = await deps.member.expireHeld();
    const report = await tickWorker(deps.execution);
    // Webhooks last: a job run above may have just settled a payment.
    const hooks = (await deps.webhooks.deliver?.()) ?? { delivered: 0, failed: 0 };
    const failed = report.jobs.filter((j) => j.kind !== "done");
    for (const j of failed) console.error(JSON.stringify({ event: "job_failed", ...j }));
    return c.json({
      matched: report.matched,
      unmatched: report.unmatched,
      jobs: report.jobs.length,
      failed: failed.length,
      expired: expiry.expired,
      webhooksDelivered: hooks.delivered,
      webhooksFailed: hooks.failed,
    });
  });
  return app;
}
