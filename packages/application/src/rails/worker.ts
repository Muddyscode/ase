/**
 * The worker: claim due jobs, run each, record how it went (ADR 0009, 2.3
 * and 2.10). Every handler is safe to run twice, so a crash anywhere only
 * means the job runs again when its lease runs out.
 */
import { instant, type Instant, type IntentId, type WorkspaceId } from "@ase/domain";
import {
  BadJobError,
  closeCard,
  confirmPayout,
  executeIntent,
  freezeCard,
  giveUp,
  intentIdOf,
  sweepCardAttempt,
  type ExecutionDeps,
  type JobOutcome,
} from "./execute";
import { sealReceipt } from "../receipts/seal";
import type { Job } from "./ports";
import { applyWebhook, sweepCard } from "./settle";

/** A claimed job belongs to one worker for this long. */
export const JOB_LEASE_MS = 30_000;
/** After this many failed runs a job is given up (ADR 0009, A10). */
export const MAX_JOB_ATTEMPTS = 8;
/** Closing a surplus card is never given up: an open stray card is the one thing we must not leave. */
const NEVER_DIES = new Set(["close_card"]);

/** Wait before retrying after `attempts` failed runs: 2, 4, 8 ... seconds, at most 5 minutes. */
export function retryDelayMs(attempts: number): number {
  return Math.min(2 ** Math.max(1, Math.min(attempts, 20)) * 1_000, 300_000);
}

async function handle(deps: ExecutionDeps, job: Job): Promise<JobOutcome> {
  const ws = job.workspaceId;
  switch (job.kind) {
    case "execute_intent":
      return executeIntent(deps, ws, intentIdOf(job.payload));
    case "confirm_payout":
      return confirmPayout(deps, ws, intentIdOf(job.payload));
    case "sweep_card_attempt":
      return sweepCardAttempt(deps, ws, job.payload);
    case "close_card":
      return closeCard(deps, ws, job.payload);
    case "freeze_card":
      return freezeCard(deps, ws, job.payload);
    case "apply_webhook":
      return applyWebhook(deps, ws, job.payload);
    case "sweep_card":
      return sweepCard(deps, ws, job.payload);
    case "seal_receipt":
      if (deps.seal === undefined) throw new Error("receipt sealing is not wired");
      await sealReceipt(deps.seal, ws, intentIdOf(job.payload));
      return { kind: "done" };
    default:
      // Not ours: give it up rather than guess.
      throw new BadJobError(`unknown job kind ${job.kind}`);
  }
}

export type JobReport =
  | { readonly kind: "done" }
  | { readonly kind: "retry"; readonly at: Instant; readonly error: string }
  | { readonly kind: "dead"; readonly error: string };

async function finish(deps: ExecutionDeps, ws: WorkspaceId, job: Job, outcome: JobOutcome) {
  await deps.store.inWorkspace(ws, async (tx) => {
    if (outcome.kind === "done") await tx.finishJob(job.id, "done");
    else await tx.retryJob(job.id, outcome.at);
  });
}

const messageOf = (error: unknown): string =>
  error instanceof Error ? error.message : String(error);

/** The intent a dying job was working on, or null if its payload names none. */
function intentOrNull(job: Job): IntentId | null {
  if (job.kind !== "execute_intent" && job.kind !== "confirm_payout") return null;
  try {
    return intentIdOf(job.payload);
  } catch {
    return null;
  }
}

async function runOnce(deps: ExecutionDeps, job: Job): Promise<JobReport> {
  let outcome: JobOutcome;
  try {
    outcome = await handle(deps, job);
  } catch (error) {
    const message = messageOf(error);
    const hopeless = error instanceof BadJobError;
    if ((hopeless || job.attempts >= MAX_JOB_ATTEMPTS) && !NEVER_DIES.has(job.kind)) {
      // Put the intent somewhere safe first. If that fails too, this throws
      // and the job is not marked dead: it runs again when its lease ends.
      const intentId = intentOrNull(job);
      if (intentId !== null) await giveUp(deps, job.workspaceId, intentId);
      await deps.store.inWorkspace(job.workspaceId, (tx) => tx.finishJob(job.id, "dead"));
      return { kind: "dead", error: message };
    }
    const at = instant(deps.clock.now() + retryDelayMs(job.attempts));
    await finish(deps, job.workspaceId, job, { kind: "retry", at });
    return { kind: "retry", at, error: message };
  }
  await finish(deps, job.workspaceId, job, outcome);
  return outcome.kind === "done" ? { kind: "done" } : { kind: "retry", at: outcome.at, error: "" };
}

/**
 * Run one claimed job to its recorded end. Never throws: if even recording
 * fails, nothing is written and the job runs again once its lease runs out.
 */
export async function runJob(deps: ExecutionDeps, job: Job): Promise<JobReport> {
  try {
    return await runOnce(deps, job);
  } catch (error) {
    return {
      kind: "retry",
      at: instant(deps.clock.now() + JOB_LEASE_MS),
      error: `not recorded: ${messageOf(error)}`,
    };
  }
}

/** Claim up to `limit` due jobs and run them one after another. Returns what happened. */
export async function runWorker(deps: ExecutionDeps, limit = 10): Promise<readonly JobReport[]> {
  const jobs = await deps.store.claimJobs(limit, JOB_LEASE_MS, deps.clock.now());
  const reports: JobReport[] = [];
  for (const job of jobs) reports.push(await runJob(deps, job));
  return reports;
}

// --- The bounded worker tick (ADR 0010, 2.8) -------------------------------------

/** A hosted tick stops claiming new work after this long. */
export const TICK_BUDGET_MS = 25_000;

export interface TickReport {
  readonly matched: number;
  readonly unmatched: number;
  readonly jobs: readonly JobReport[];
}

/**
 * One bounded run of the worker: match early webhooks, then claim and run
 * jobs until none are due or the budget is spent. Every job is safe to run
 * twice, so two ticks overlapping cost only a skipped lease.
 */
export async function tickWorker(
  deps: ExecutionDeps,
  budgetMs = TICK_BUDGET_MS,
): Promise<TickReport> {
  const started = Date.now();
  const { matched, unmatched } = await deps.store.matchWebhooks(deps.clock.now());
  const jobs: JobReport[] = [];
  while (Date.now() - started < budgetMs) {
    const batch = await runWorker(deps, 10);
    jobs.push(...batch);
    if (batch.length === 0) break;
  }
  return { matched, unmatched, jobs };
}
