import { AgentId, IntentId, MandateId, Money, WorkspaceId, instant } from "@ase/domain";
import { describe, expect, it } from "vitest";
import type { HeldPaymentRecord } from "../approvals/ports";
import type { InboxCursor, Member, MemberRole } from "../member/ports";
import type { PaymentFilter, PaymentsStore, StatusTotal, SummaryTotals } from "./ports";
import { INTENT_STATUSES } from "@ase/domain";
import { PAYMENTS_PAGE_MAX, STAGE_OF, listPayments, summarisePayments } from "./payments";

const WS = WorkspaceId("ws_a");
const as = (role: MemberRole): Member => ({ userId: "u", workspaceId: WS, role });

const record = (n: number): HeldPaymentRecord => ({
  intent: {
    id: IntentId(`i${String(n).padStart(3, "0")}`),
    agentId: AgentId("agent"),
    mandateId: MandateId("m1"),
    idempotencyKey: `k${n}`,
    requestHash: "h",
    rail: "transfer",
    amount: Money.of(100_000n, "NGN"),
    merchant: null,
    payeeId: null,
    task: "Pay",
    reason: "Because",
    status: "settled",
    decision: { outcome: "approve", checks: [] },
    fx: null,
    createdAt: instant(1_000_000 - n),
  },
  agentName: "Ops agent",
  preparedBy: null,
  nairaMinor: 100_000n,
  quotedNairaMinor: 100_000n,
  answers: [],
});

/** Records the calls, answers `rows` of what it holds. */
function store(count: number) {
  const calls: { filter: PaymentFilter; before: InboxCursor | null; limit: number }[] = [];
  const all = Array.from({ length: count }, (_, i) => record(i));
  const s: PaymentsStore = {
    inWorkspace: (_ws, fn) =>
      fn({
        list: (filter, before, limit) => {
          calls.push({ filter, before, limit });
          return Promise.resolve(all.slice(0, limit));
        },
        one: () => Promise.resolve(null),
        totals: () => Promise.reject(new Error("not used")),
        desk: () => Promise.resolve(null),
      }),
  };
  return { s, calls };
}

const none: PaymentFilter = {
  state: null,
  payeeId: null,
  currency: null,
  fromDay: null,
  toDay: null,
};

describe("listPayments", () => {
  it("asks for one extra row to know whether another page exists", async () => {
    const { s, calls } = store(5);
    const out = await listPayments(s)(as("finance_viewer"), none, null, 2);
    expect(calls[0]?.limit).toBe(3);
    expect(out).toMatchObject({ kind: "page", next: { id: "i001" } });
    if (out.kind === "page") expect(out.items).toHaveLength(2);

    const last = await listPayments(s)(as("payer"), none, null, 5);
    expect(last).toMatchObject({ kind: "page", next: null });
  });

  it("keeps the page between 1 and 50", async () => {
    const { s, calls } = store(0);
    await listPayments(s)(as("owner"), none, null, 500);
    await listPayments(s)(as("owner"), none, null, 0);
    expect(calls.map((c) => c.limit)).toEqual([PAYMENTS_PAGE_MAX + 1, 2]);
  });

  it("refuses developers, and a range that ends before it starts", async () => {
    const { s, calls } = store(1);
    expect(await listPayments(s)(as("developer"), none, null, 10)).toEqual({ kind: "forbidden" });
    const backwards = { ...none, fromDay: "2026-12-02", toDay: "2026-12-01" };
    expect(await listPayments(s)(as("owner"), backwards, null, 10)).toEqual({
      kind: "bad_range",
    });
    const odd = { ...none, fromDay: "2 Dec" };
    expect(await listPayments(s)(as("owner"), odd, null, 10)).toEqual({ kind: "bad_range" });
    expect(calls).toHaveLength(0);
  });
});

describe("summarisePayments", () => {
  const NOW = instant(Date.UTC(2026, 11, 18, 12));
  const line = (
    status: StatusTotal["status"],
    currency: "NGN" | "USD",
    count: number,
    amountMinor: bigint,
    nairaMinor: bigint,
    nairaMissing = 0,
  ): StatusTotal => ({ status, currency, count, amountMinor, nairaMinor, nairaMissing });

  function totalsStore(t: SummaryTotals) {
    const asked: { period: string; open: readonly string[]; stopped: readonly string[] }[] = [];
    const s: PaymentsStore = {
      inWorkspace: (_ws, fn) =>
        fn({
          list: () => Promise.resolve([]),
          one: () => Promise.resolve(null),
          totals: (period, now, open, stopped) => {
            expect(now).toBe(NOW);
            asked.push({ period, open, stopped });
            return Promise.resolve(t);
          },
          desk: () => Promise.resolve(null),
        }),
    };
    return { s, asked };
  }
  const clock = { now: () => NOW };
  const window = { fromDay: "2026-12-01", toDay: "2026-12-31", timezone: "Africa/Lagos" };

  it("puts every status in one stage", () => {
    expect(Object.keys(STAGE_OF).sort()).toEqual([...INTENT_STATUSES].sort());
  });

  it("adds by currency, naira first, and asks the store for the right statuses", async () => {
    const { s, asked } = totalsStore({
      ...window,
      settled: [
        line("settled", "USD", 2, 4_000n, 6_400_000n),
        line("settled", "NGN", 3, 900_000n, 900_000n),
      ],
      open: [
        line("awaiting_approval", "NGN", 1, 50_000n, 50_000n),
        line("sending", "NGN", 1, 20_000n, 20_000n),
        line("approved", "NGN", 2, 30_000n, 30_000n),
        line("needs_attention", "USD", 1, 1_000n, 0n, 1),
      ],
      stoppedInWindow: 4,
    });
    const out = await summarisePayments(s, clock)(as("owner"), "month");
    if (out.kind !== "summary") throw new Error(out.kind);
    const sum = out.summary;
    expect(sum.paid).toEqual([
      { currency: "NGN", count: 3, totalMinor: 900_000n, nairaMinor: 900_000n },
      { currency: "USD", count: 2, totalMinor: 4_000n, nairaMinor: 6_400_000n },
    ]);
    expect(sum.waiting).toEqual([{ currency: "NGN", count: 1, totalMinor: 50_000n }]);
    expect(sum.moving).toEqual([{ currency: "NGN", count: 3, totalMinor: 50_000n }]);
    expect(sum.attention).toEqual([{ currency: "USD", count: 1, totalMinor: 1_000n }]);
    expect(sum.stopped).toBe(4);
    expect(sum.fromDay).toBe("2026-12-01");
    expect(asked[0]?.period).toBe("month");
    expect(asked[0]?.open).toContain("awaiting_approval");
    expect(asked[0]?.open).not.toContain("settled");
    expect(asked[0]?.stopped).toEqual(["blocked", "rejected", "expired", "failed", "voided"]);
  });

  it("gives no naira value when a dollar payment has no locked price", async () => {
    const { s } = totalsStore({
      ...window,
      settled: [
        line("settled", "USD", 1, 2_000n, 3_000_000n),
        line("settled", "USD", 1, 1_000n, 0n, 1),
      ],
      open: [],
      stoppedInWindow: 0,
    });
    const out = await summarisePayments(s, clock)(as("finance_viewer"), "week");
    if (out.kind !== "summary") throw new Error(out.kind);
    expect(out.summary.paid).toEqual([
      { currency: "USD", count: 2, totalMinor: 3_000n, nairaMinor: null },
    ]);
  });

  it("refuses developers", async () => {
    const { s } = totalsStore({ ...window, settled: [], open: [], stoppedInWindow: 0 });
    expect((await summarisePayments(s, clock)(as("developer"), "month")).kind).toBe("forbidden");
  });
});
