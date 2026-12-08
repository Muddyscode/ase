/**
 * Wires the worker: the Postgres stores, the clock and timer, and the rails.
 * Unit 8 runs on mock rails only (CLAUDE.md: build on the mocks; Monnify's
 * sandbox comes later, ADR 0009 Q1).
 */
import {
  mockBiller,
  mockIssuer,
  mockTransfers,
  noFaults,
  postgresExecutionStore,
  postgresRailHealth,
  type Database,
  type FaultPlan,
  type MockBiller,
  type MockIssuer,
  type MockTransfers,
} from "@ase/adapters";
import {
  authoriseCardCharge,
  type Clock,
  type ExecutionDeps,
  type ExecutionStore,
  type Rails,
  type Timer,
} from "@ase/application";
import { instant } from "@ase/domain";

export const systemClock: Clock = { now: () => instant(Date.now()) };

export interface MockRails extends Rails {
  readonly issuers: readonly MockIssuer[];
  readonly transfers: readonly MockTransfers[];
  readonly billers: readonly MockBiller[];
}

export interface MockRailOptions {
  readonly timer: Timer;
  readonly clock: Clock;
  /** Where the issuer asks before approving a charge. */
  readonly store: ExecutionStore;
  readonly faults?: FaultPlan;
  /** The issuer's own wait for Àṣẹ's answer; defaults to `timer`. */
  readonly authoriseTimer?: Timer;
  /** Keeps card references unique when several mock instances share a database. */
  readonly refPrefix?: string;
}

/** Three issuers, two transfer providers and one biller, all mocks. */
export function mockRails(options: MockRailOptions): MockRails {
  const faults = options.faults ?? noFaults;
  const authorise = authoriseCardCharge({ store: options.store, clock: options.clock });
  const issuer = (id: string) =>
    mockIssuer({
      id,
      timer: options.timer,
      faults,
      authorise,
      now: () => options.clock.now(),
      ...(options.refPrefix === undefined ? {} : { refPrefix: options.refPrefix }),
      ...(options.authoriseTimer === undefined ? {} : { authoriseTimer: options.authoriseTimer }),
    });
  return {
    issuers: [issuer("mock-issuer-a"), issuer("mock-issuer-b"), issuer("mock-issuer-c")],
    transfers: [
      mockTransfers({ id: "mock-transfer-a", timer: options.timer, faults }),
      mockTransfers({ id: "mock-transfer-b", timer: options.timer, faults }),
    ],
    billers: [mockBiller({ id: "mock-biller-a", timer: options.timer, faults })],
  };
}

export function workerDeps(
  db: Database,
  timer: Timer,
  clock: Clock = systemClock,
): ExecutionDeps & { readonly rails: MockRails } {
  const store = postgresExecutionStore(db);
  return {
    store,
    health: postgresRailHealth(db),
    rails: mockRails({ timer, clock, store }),
    clock,
    timer,
  };
}
