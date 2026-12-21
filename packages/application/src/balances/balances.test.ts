import { WorkspaceId, instant } from "@ase/domain";
import { describe, expect, it } from "vitest";
import type { Member } from "../member/ports";
import { listBalances, runwayFor, typeBalance } from "./balances";
import type { BalancesStore, TypedBalanceRecord } from "./ports";

const WS = WorkspaceId("00000000-0000-4000-8000-000000000001");
const DAY = 24 * 60 * 60 * 1000;
const NOW = instant(100 * DAY);
const clock = { now: () => NOW };

describe("runwayFor", () => {
  it("rounds down to a tenth of a month and never flatters the figure", () => {
    // 90,000 over 90 days is 30,000 a month; 89,999 lasts 2.99 months, shown as 2.9.
    expect(runwayFor(89_999n, { currency: "NGN", paidMinor: 90_000n, days: 90 })).toEqual({
      monthlyMinor: 30_000n,
      basisDays: 90,
      months: 2.9,
    });
  });

  it("has no months when nothing was paid", () => {
    expect(runwayFor(5_000n, { currency: "NGN", paidMinor: 0n, days: 90 }).months).toBeNull();
    expect(runwayFor(5_000n, undefined).months).toBeNull();
  });

  it("reads a young workspace's pace over the days it has existed", () => {
    expect(runwayFor(60_000n, { currency: "USD", paidMinor: 10_000n, days: 10 })).toEqual({
      monthlyMinor: 30_000n,
      basisDays: 10,
      months: 2,
    });
  });
});

function store(rows: TypedBalanceRecord[]): BalancesStore {
  return {
    inWorkspace: (_ws, fn) =>
      fn({
        latest: () => Promise.resolve(rows),
        recentSpend: () =>
          Promise.resolve([{ currency: "NGN" as const, paidMinor: 300_000n, days: 90 }]),
        type: (userId, currency, amountMinor) => {
          const r = { currency, amountMinor, typedBy: userId, typedByName: null, typedAt: NOW };
          rows.push(r);
          return Promise.resolve(r);
        },
      }),
  };
}

const as = (role: Member["role"]): Member => ({ userId: "u1", workspaceId: WS, role });

describe("balances", () => {
  it("marks a figure older than 30 days as out of date", async () => {
    const s = store([
      {
        currency: "NGN",
        amountMinor: 1n,
        typedBy: "u1",
        typedByName: "Ada",
        typedAt: instant(NOW - 31 * DAY),
      },
    ]);
    const out = await listBalances(s, clock)(as("finance_viewer"));
    expect(out.kind === "balances" && out.items[0]?.stale).toBe(true);
  });

  it("refuses developers both ways, and figures out of range", async () => {
    const s = store([]);
    expect((await listBalances(s, clock)(as("developer"))).kind).toBe("forbidden");
    expect((await typeBalance(s, clock)(as("developer"), "NGN", 1n)).kind).toBe("forbidden");
    expect((await typeBalance(s, clock)(as("owner"), "NGN", -1n)).kind).toBe("out_of_range");
    expect((await typeBalance(s, clock)(as("owner"), "NGN", 10n ** 15n + 1n)).kind).toBe(
      "out_of_range",
    );
    const ok = await typeBalance(s, clock)(as("payer"), "NGN", 0n);
    expect(ok.kind === "typed" && ok.balance.amountMinor).toBe(0n);
  });
});
