/**
 * The replay proof (ADR 0010, 2.9). On top of the chaos run's faults and
 * crashes, the merchant charges, captures and sometimes refunds, a bank
 * sometimes returns a settled transfer, and every signed webhook arrives 1
 * to 5 times, shuffled, sometimes several copies at once. Every run must
 * end with each effect on money recorded once and the ledger matching what
 * the providers really did.
 *
 * Then the walls are taken down on purpose, to prove the test would notice.
 */
import { describe, expect, it } from "vitest";
import { chaos } from "./chaos";
import { memoryWorld } from "./memory-world";

const ALL_DOWN = { webhooks: false, settlements: false, status: false };

describe("the replay proof on the memory store", () => {
  it("500 runs: every webhook replayed, each effect on money once", async () => {
    const summary = await chaos(memoryWorld, 500, { replay: true });
    console.log(JSON.stringify({ ...summary, failures: summary.failures.length }, null, 2));
    expect(summary.failures.map((f) => ({ seed: f.seed, problems: f.problems }))).toEqual([]);
    expect(summary.doubleEffects).toBe(0);
    expect(summary.duplicateTransfers).toBe(0);
    expect(summary.duplicateLiveCards).toBe(0);
    // Every run's receipt chain verified (ADR 0011, 2.9), refunds and reversals as addenda.
    expect(summary.brokenChains).toBe(0);
    expect(summary.receiptEntries).toBeGreaterThan(2 * summary.runs);
    // Not vacuous: copies really were replayed, and every path was taken.
    expect(summary.deliveries).toBeGreaterThan(2 * summary.events);
    for (const outcome of [
      "card settled, transfer settled",
      "card voided, transfer settled",
      "card settled, transfer needs_attention",
    ]) {
      expect(summary.outcomes[outcome] ?? 0).toBeGreaterThan(0);
    }
  }, 300_000);

  it("the deliberate break: with all three walls down, replays move money twice", async () => {
    const summary = await chaos(() => memoryWorld({ walls: () => ALL_DOWN }), 200, {
      replay: true,
    });
    console.log(`walls down: ${summary.doubleEffects} of 200 runs recorded an effect twice`);
    expect(summary.doubleEffects).toBeGreaterThan(0);
    expect(summary.failures.length).toBeGreaterThan(0);
  }, 300_000);
});
