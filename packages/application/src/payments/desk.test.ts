import {
  AgentId,
  MandateId,
  Money,
  WorkspaceId,
  createMandate,
  instant,
  type Mandate,
} from "@ase/domain";
import { beforeEach, describe, expect, it } from "vitest";
import { submitSpendIntent } from "../intents/submit-spend-intent";
import type { Member, MemberRole } from "../member/ports";
import {
  fakeChecker,
  fakeFx,
  fakeHasher,
  manualTimer,
  memoryStore,
  memoryWorld,
  type MemoryWorld,
} from "../test-support/memory-store";
import { DESK_KEY_MAX, DESK_TASK, preparePayment, type DeskPayment } from "./desk";
import type { PaymentsStore } from "./ports";

// Wednesday 2 December 2026, 12:00 in Lagos.
const NOW = instant(Date.UTC(2026, 11, 2, 11, 0));
const WS = WorkspaceId("ws_a");
const DESK = AgentId("agent_desk");
const AGENT = AgentId("agent_ops");

const rules = (agentId: AgentId, currency: "USD" | "NGN", version: number): Mandate =>
  createMandate({
    id: MandateId(`m_${agentId}_${currency}`),
    workspaceId: WS,
    agentId,
    version,
    purpose: "Pay what the business owes",
    currency,
    period: "month",
    periodBudget: Money.of(currency === "USD" ? 40_000n : 20_000_000n, currency),
    singlePaymentCap: Money.of(currency === "USD" ? 15_000n : 5_000_000n, currency),
    approvalThreshold: Money.of(currency === "USD" ? 10_000n : 4_000_000n, currency),
    payees:
      currency === "USD"
        ? { card: { mode: "allow", merchants: ["vercel.com"] } }
        : { transfer: { payeeIds: [], tags: ["suppliers"] } },
    maxRequestsPerHour: 30,
    timeWindow: null,
    activeFrom: instant(Date.UTC(2026, 10, 1)),
    revokedAt: null,
  });

const as = (role: MemberRole, userId = "u_owner"): Member => ({ userId, workspaceId: WS, role });

const card = (over: Partial<DeskPayment> = {}): DeskPayment => ({
  idempotencyKey: "vercel-dec",
  requestHash: "a".repeat(64),
  rail: "card",
  amountMinor: 2_000n,
  currency: "USD",
  merchant: "vercel.com",
  payeeId: null,
  task: null,
  reason: "December hosting",
  ...over,
});

let world: MemoryWorld;
let submit: ReturnType<typeof submitSpendIntent>;
let prepare: ReturnType<typeof preparePayment>;
let desk: AgentId | null;

beforeEach(() => {
  world = memoryWorld();
  world.agents.set(DESK, { id: DESK, status: "active", workspaceId: WS, desk: true });
  world.agents.set(AGENT, { id: AGENT, status: "active", workspaceId: WS });
  world.mandates.push(rules(DESK, "NGN", 1), rules(DESK, "USD", 2), rules(AGENT, "USD", 1));
  desk = DESK;
  submit = submitSpendIntent({
    store: memoryStore(world),
    clock: { now: () => NOW },
    checker: fakeChecker(),
    hasher: fakeHasher,
    timer: manualTimer(),
    fx: fakeFx(() => NOW),
  });
  const payments: PaymentsStore = {
    inWorkspace: (_ws, fn) =>
      fn({
        list: () => Promise.resolve([]),
        one: () => Promise.resolve(null),
        totals: () => Promise.reject(new Error("not used")),
        desk: () => Promise.resolve(desk),
      }),
  };
  prepare = preparePayment({ payments, submit });
});

const intentOf = (out: Awaited<ReturnType<typeof prepare>>) => {
  if (out.kind !== "created" && out.kind !== "replayed") throw new Error(`got ${out.kind}`);
  return out.intent;
};

describe("preparePayment", () => {
  it("records who prepared it, on the desk, with the default task", async () => {
    const intent = intentOf(await prepare(as("owner"), card()));
    expect(intent.agentId).toBe(DESK);
    expect(intent.task).toBe(DESK_TASK);
    const stored = world.intents.find((i) => i.id === intent.id);
    expect(stored?.preparedBy).toBe("u_owner");
    expect(stored?.idempotencyKey).toBe("u_owner:vercel-dec");
  });

  it("lets owners and payers prepare, and no one else", async () => {
    expect((await prepare(as("payer", "u_payer"), card())).kind).toBe("created");
    for (const role of ["approver", "developer", "finance_viewer"] as const) {
      expect(await prepare(as(role, `u_${role}`), card())).toEqual({ kind: "forbidden" });
    }
    expect(world.intents).toHaveLength(1);
  });

  it("judges a payment by the rule set in its own currency", async () => {
    const intent = intentOf(await prepare(as("owner"), card()));
    expect(intent.mandateId).toBe(MandateId(`m_${DESK}_USD`));
  });

  it("gives each person their own keys", async () => {
    const first = intentOf(await prepare(as("owner", "u_a"), card()));
    const again = await prepare(as("owner", "u_a"), card());
    const other = intentOf(await prepare(as("payer", "u_b"), card()));
    expect(again).toMatchObject({ kind: "replayed", intent: { id: first.id } });
    expect(other.id).not.toBe(first.id);
  });

  it("is not held by a workspace pause, though an agent's payment is", async () => {
    world.pauses.set(WS, { pausedUntil: null });
    const mine = intentOf(await prepare(as("owner"), card()));
    expect(mine.decision?.checks.map((c) => c.rule)).not.toContain("workspace_paused");

    const theirs = await submit({
      agent: { agentId: AGENT, workspaceId: WS },
      idempotencyKey: "agent-1",
      requestHash: "b".repeat(64),
      rail: "card",
      amountMinor: 2_000n,
      currency: "USD",
      merchant: "vercel.com",
      payeeId: null,
      task: "Pay hosting",
      reason: "December hosting",
    });
    if (theirs.kind !== "created") throw new Error(theirs.kind);
    expect(theirs.intent.decision?.checks.map((c) => c.rule)).toContain("workspace_paused");
  });

  it("refuses a key too long to keep, and a workspace with no desk", async () => {
    await expect(
      prepare(as("owner"), card({ idempotencyKey: "k".repeat(DESK_KEY_MAX + 1) })),
    ).rejects.toThrow(RangeError);
    desk = null;
    expect(await prepare(as("owner"), card())).toEqual({ kind: "no_desk" });
  });
});

describe("a repeating payment's standing approval", () => {
  const onDesk = (amountMinor: bigint, standingApprovalMinor?: bigint, key = "rep-1") =>
    submit({
      agent: { agentId: DESK, workspaceId: WS },
      idempotencyKey: key,
      requestHash: "c".repeat(64),
      rail: "card",
      amountMinor,
      currency: "USD",
      merchant: "vercel.com",
      payeeId: null,
      task: DESK_TASK,
      reason: "Monthly hosting",
      preparedBy: "u_owner",
      ...(standingApprovalMinor === undefined ? {} : { standingApprovalMinor }),
    });
  const threshold = (out: Awaited<ReturnType<typeof onDesk>>) => {
    if (out.kind !== "created") throw new Error(out.kind);
    return out.intent.decision?.checks.find((c) => c.rule === "approval_threshold");
  };

  it("lets a payment above the threshold through when it is within the standing approval", async () => {
    const out = await onDesk(12_000n, 12_000n);
    expect(threshold(out)?.outcome).toBe("pass");
    if (out.kind !== "created") throw new Error(out.kind);
    expect(out.intent.decision?.checks.filter((c) => c.outcome !== "pass")).toEqual([]);
    const stored = world.intents.find((i) => i.id === out.intent.id);
    expect(stored?.standingApproval?.minor).toBe(12_000n);
  });

  it("sends a payment above the standing approval to a person, even below the threshold", async () => {
    const out = await onDesk(5_000n, 4_000n);
    expect(threshold(out)?.outcome).toBe("review");
    if (out.kind !== "created") throw new Error(out.kind);
    expect(out.intent.status).toBe("awaiting_approval");
  });

  it("never lifts the single-payment cap", async () => {
    const out = await onDesk(20_000n, 20_000n);
    if (out.kind !== "created") throw new Error(out.kind);
    expect(out.intent.status).toBe("blocked");
  });

  it("comes only with the payments desk, and is above zero", async () => {
    await expect(
      submit({
        agent: { agentId: AGENT, workspaceId: WS },
        idempotencyKey: "agent-standing",
        requestHash: "d".repeat(64),
        rail: "card",
        amountMinor: 2_000n,
        currency: "USD",
        merchant: "vercel.com",
        payeeId: null,
        task: "Pay hosting",
        reason: "December hosting",
        standingApprovalMinor: 2_000n,
      }),
    ).rejects.toThrow("payments desk");
    await expect(onDesk(2_000n, 0n, "rep-zero")).rejects.toThrow("above zero");
  });
});
