/**
 * Unit 8's done-when (ADR 0009): 1,000 chaos runs, with injected timeouts,
 * lost answers, crashes and double runs, leave 0 duplicate live cards and 0
 * duplicate transfers. Then the rule is broken on purpose, to prove the test
 * would notice.
 */
import { ConstraintError } from "@ase/application/test-support";
import type { ExecTransaction, ExecutionStore } from "@ase/application";
import type { WorkspaceId } from "@ase/domain";
import { describe, expect, it } from "vitest";
import { chaos, chaosRun } from "./chaos";
import { memoryWorld } from "./memory-world";

describe("chaos on the memory store", () => {
  it("1,000 runs: no duplicate cards or transfers, and every run ends consistent", async () => {
    const summary = await chaos(memoryWorld, 1_000, { faultRate: 0.3, crashRate: 0.05 });
    console.log(JSON.stringify({ ...summary, failures: summary.failures.length }, null, 2));
    expect(summary.duplicateLiveCards).toBe(0);
    expect(summary.duplicateTransfers).toBe(0);
    expect(summary.strayCardChargesApproved).toBe(0);
    expect(summary.failures.map((f) => ({ seed: f.seed, problems: f.problems }))).toEqual([]);
    // The faults were real: some payments failed over, some went to a person.
    expect(Object.keys(summary.outcomes).length).toBeGreaterThan(2);
  }, 120_000);

  it("the same seed replays the same run", async () => {
    const a = await chaosRun(memoryWorld(), { seed: 42 });
    const b = await chaosRun(memoryWorld(), { seed: 42 });
    expect(b.observed).toEqual(a.observed);
  });
});

/**
 * Break rule 2.2 ("an unknown payout is asked about, never sent again") on
 * purpose: the store stops showing unknown attempts, so the code believes
 * nothing is in flight.
 */
const refusals = { count: 0 };

function hideUnknown(store: ExecutionStore, alsoSilenceTheDatabase: boolean): ExecutionStore {
  const wrap = (tx: ExecTransaction): ExecTransaction => {
    let hidden = 0;
    return {
      ...tx,
      async attempts(id) {
        const all = await tx.attempts(id);
        hidden = all.filter((a) => a.status === "unknown").length;
        return all.filter((a) => a.status !== "unknown");
      },
      async insertAttempt(id, rail, provider, attemptNo, key, at) {
        try {
          // The code numbers attempts from what it saw; skip past the hidden ones.
          await tx.insertAttempt(id, rail, provider, attemptNo + hidden, key, at);
        } catch (error) {
          // The database's own guard refuses the resend. Silencing it breaks the second wall.
          if (error instanceof ConstraintError) refusals.count += 1;
          if (!(alsoSilenceTheDatabase && error instanceof ConstraintError)) throw error;
        }
      },
    };
  };
  return {
    claimJobs: (l, lease, now) => store.claimJobs(l, lease, now),
    inWorkspace: <T>(ws: WorkspaceId, fn: (tx: ExecTransaction) => Promise<T>) =>
      store.inWorkspace(ws, (tx) => fn(wrap(tx))),
  };
}

describe("the deliberate break", () => {
  const RUNS = 200;

  it("with the rule broken in the code only, the database guard still stops every resend", async () => {
    refusals.count = 0;
    const summary = await chaos(memoryWorld, RUNS, {
      breakStore: (s) => hideUnknown(s, false),
    });
    console.log(`deliberate break, code only: the database refused ${refusals.count} resends`);
    expect(refusals.count).toBeGreaterThan(0);
    expect(summary.duplicateTransfers).toBe(0);
  }, 60_000);

  it("with both walls broken, the chaos test finds duplicate transfers", async () => {
    const summary = await chaos(memoryWorld, RUNS, {
      breakStore: (s) => hideUnknown(s, true),
    });
    console.log(`deliberate break: ${summary.duplicateTransfers} of ${RUNS} runs sent twice`);
    expect(summary.duplicateTransfers).toBeGreaterThan(0);
  }, 60_000);
});
