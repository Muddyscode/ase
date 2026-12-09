/**
 * Chaos on a real Postgres server (ADR 0009, 2.11): 100 runs, then 50 of
 * the replay proof (ADR 0010, 2.9). The workers
 * spread over several connections so they truly race for row locks, which
 * PGlite (one connection) cannot do.
 *
 * Skipped unless both URLs are set. CI sets them against its throwaway
 * Postgres container. Never point them at ase-dev or production: the test
 * inserts rows as the owner.
 *   TEST_PG_OWNER_URL  a superuser or owner connection, to seed rows
 *   TEST_PG_APP_URL    the same database as ase_app (no BYPASSRLS)
 */
import { postgresDatabase, systemTimer } from "@ase/adapters";
import { afterAll, describe, expect, it } from "vitest";
import { chaos } from "./chaos";
import { postgresWorld, roundRobin } from "./postgres-world";

const OWNER_URL = process.env["TEST_PG_OWNER_URL"];
const APP_URL = process.env["TEST_PG_APP_URL"];
const CONNECTIONS = 4;
const RUNS = 100;
const REPLAY_RUNS = 50;

describe.skipIf(OWNER_URL === undefined || APP_URL === undefined)("chaos on real Postgres", () => {
  const owner = postgresDatabase(OWNER_URL ?? "");
  const pools = Array.from({ length: CONNECTIONS }, () => postgresDatabase(APP_URL ?? ""));
  const world = postgresWorld(owner, roundRobin(pools));

  afterAll(async () => {
    await Promise.all([owner.end(), ...pools.map((p) => p.end())]);
  });

  it(`${RUNS} runs over ${CONNECTIONS} connections: no duplicates, every run consistent`, async () => {
    // A database kept between sessions holds global breakers and statistics
    // stamped in earlier sessions' virtual time: start after all of it. Its
    // issuer references are unique across workspaces, and the mock issuer
    // names cards by seed: start at a seed it has not seen (one workspace
    // per run). On CI's empty database this is seed 10,000 at time zero.
    const [latest] = await owner.query<{ ms: string | null; runs: number }>(
      `select floor(extract(epoch from greatest(
         (select max(created_at) from rail_attempts),
         (select max(run_after) from outbox)
       )) * 1000)::bigint::text as ms,
       (select count(*)::integer from workspaces) as runs`,
    );
    const summary = await chaos(() => world, RUNS, {
      startAt: Number(latest?.ms ?? 0) + 3_600_000,
      faultRate: 0.3,
      crashRate: 0.05,
      // The issuer's 2 s wait for our answer runs in real time: our answer needs real queries.
      authoriseTimer: systemTimer,
      firstSeed: 10_000 + (latest?.runs ?? 0),
    });
    console.log(JSON.stringify({ ...summary, failures: summary.failures.length }, null, 2));
    expect(summary.duplicateLiveCards).toBe(0);
    expect(summary.duplicateTransfers).toBe(0);
    expect(summary.strayCardChargesApproved).toBe(0);
    // ADR 0011: every run's receipt chain verifies, with real signatures.
    expect(summary.brokenChains).toBe(0);
    expect(summary.receiptEntries).toBeGreaterThan(0);
    expect(summary.failures.map((f) => ({ seed: f.seed, problems: f.problems }))).toEqual([]);
    expect(summary.outcomes["card voided, transfer settled"] ?? 0).toBeGreaterThan(60);
  }, 600_000);

  it(`the replay proof: ${REPLAY_RUNS} runs, every webhook replayed over ${CONNECTIONS} connections`, async () => {
    const [latest] = await owner.query<{ ms: string | null; runs: number }>(
      `select floor(extract(epoch from greatest(
         (select max(created_at) from rail_attempts),
         (select max(run_after) from outbox)
       )) * 1000)::bigint::text as ms,
       (select count(*)::integer from workspaces) as runs`,
    );
    const summary = await chaos(() => world, REPLAY_RUNS, {
      startAt: Number(latest?.ms ?? 0) + 3_600_000,
      authoriseTimer: systemTimer,
      firstSeed: 20_000 + (latest?.runs ?? 0),
      replay: true,
    });
    console.log(JSON.stringify({ ...summary, failures: summary.failures.length }, null, 2));
    expect(summary.failures.map((f) => ({ seed: f.seed, problems: f.problems }))).toEqual([]);
    expect(summary.doubleEffects).toBe(0);
    expect(summary.brokenChains).toBe(0);
    expect(summary.deliveries).toBeGreaterThan(summary.events);
  }, 600_000);
});
