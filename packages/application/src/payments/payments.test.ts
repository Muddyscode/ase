import { AgentId, IntentId, MandateId, Money, WorkspaceId, instant } from "@ase/domain";
import { describe, expect, it } from "vitest";
import type { HeldPaymentRecord } from "../approvals/ports";
import type { InboxCursor, Member, MemberRole } from "../member/ports";
import type { PaymentFilter, PaymentsStore } from "./ports";
import { PAYMENTS_PAGE_MAX, listPayments } from "./payments";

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
        desk: () => Promise.resolve(null),
      }),
  };
  return { s, calls };
}

const none: PaymentFilter = { state: null, payeeId: null, fromDay: null, toDay: null };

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
