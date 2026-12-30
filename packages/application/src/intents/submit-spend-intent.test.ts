import {
  AgentId,
  IntentId,
  MandateId,
  Money,
  PayeeId,
  WorkspaceId,
  createMandate,
  createPayee,
  instant,
  sellMinorFor,
  type IntentStatus,
  type Mandate,
} from "@ase/domain";
import { beforeEach, describe, expect, it } from "vitest";
import {
  fakeChecker,
  fakeHasher,
  fakeFx,
  manualTimer,
  memoryStore,
  memoryWorld,
  type MemoryWorld,
} from "../test-support/memory-store";
import type { KeyGrant } from "../ports";
import type { AuthorisedAhead, SubmitCommand } from "./submit-spend-intent";
import { submitSpendIntent } from "./submit-spend-intent";

// Wednesday 2 December 2026, 12:00 in Lagos.
const NOW = instant(Date.UTC(2026, 11, 2, 11, 0));
const WS = WorkspaceId("ws_a");
const OTHER_WS = WorkspaceId("ws_b");
const AGENT = AgentId("agent_a");
const usd = (m: bigint) => Money.of(m, "USD");
const ngn = (m: bigint) => Money.of(m, "NGN");

const infra = (over: Partial<Mandate> = {}): Mandate =>
  createMandate({
    id: MandateId("m_usd"),
    workspaceId: WS,
    agentId: AGENT,
    version: 1,
    purpose: "Keep our infrastructure paid",
    currency: "USD",
    period: "month",
    periodBudget: usd(40_000n),
    singlePaymentCap: usd(15_000n),
    approvalThreshold: usd(10_000n),
    payees: { card: { mode: "allow", merchants: ["vercel.com", "openai.com"] } },
    maxRequestsPerHour: 30,
    timeWindow: null,
    activeFrom: instant(Date.UTC(2026, 10, 1)),
    revokedAt: null,
    ...over,
  });

const riders = (): Mandate =>
  infra({
    id: MandateId("m_ngn"),
    version: 2,
    purpose: "Pay riders for completed deliveries",
    currency: "NGN",
    period: "week",
    periodBudget: ngn(20_000_000n),
    singlePaymentCap: ngn(500_000n),
    approvalThreshold: ngn(400_000n),
    payees: { transfer: { payeeIds: [], tags: ["riders"] } },
  });

const RIDER = PayeeId("6f1c2a7e-4b1d-4c3e-9f2a-1b2c3d4e5f60");

let world: MemoryWorld;
let submit: ReturnType<typeof submitSpendIntent>;
let checker: ReturnType<typeof fakeChecker>;
let fx: ReturnType<typeof fakeFx>;

const LAST_MONTH = instant(Date.UTC(2026, 10, 20));

/**
 * Earlier approved payments, last month (outside this month's budget), so
 * the first-payment anomaly check does not send every test to a person.
 */
function history(target: { merchant: string } | { payeeId: PayeeId }, amounts: Money[]) {
  for (const amount of amounts) {
    world.intents.push({
      id: IntentId(`history_${world.intents.length}`),
      workspaceId: WS,
      agentId: AGENT,
      mandateId: MandateId("m_usd"),
      idempotencyKey: `history-${world.intents.length}`,
      requestHash: "0".repeat(64),
      rail: "merchant" in target ? "card" : "transfer",
      amount,
      merchant: "merchant" in target ? target.merchant : null,
      payeeId: "payeeId" in target ? target.payeeId : null,
      task: "Earlier payment",
      reason: "Earlier payment",
      status: "approved",
      decision: null,
      fx: null,
      createdAt: LAST_MONTH,
    });
  }
}

beforeEach(() => {
  world = memoryWorld();
  world.agents.set(AGENT, { id: AGENT, status: "active", workspaceId: WS });
  world.mandates.push(infra());
  history({ merchant: "vercel.com" }, [usd(2_000n), usd(9_000n), usd(9_000n)]);
  checker = fakeChecker();
  fx = fakeFx(() => NOW);
  submit = submitSpendIntent({
    store: memoryStore(world),
    clock: { now: () => NOW },
    checker,
    hasher: fakeHasher,
    timer: manualTimer(),
    fx,
  });
});

let n = 0;
const card = (over: Partial<SubmitCommand> = {}): SubmitCommand => ({
  agent: { agentId: AGENT, workspaceId: WS },
  idempotencyKey: `key-${++n}`,
  requestHash: "a".repeat(64),
  rail: "card",
  amountMinor: 2_000n,
  currency: "USD",
  merchant: "vercel.com",
  payeeId: null,
  task: "Keep the production deploy running",
  reason: "Vercel Pro renewal",
  ...over,
});

const outcomeOf = async (cmd: SubmitCommand) => {
  const r = await submit(cmd);
  if (r.kind !== "created") throw new Error(`expected created, got ${r.kind}`);
  return r.intent;
};

describe("SubmitSpendIntent: the founder's software bills (card)", () => {
  it("approves $20 to Vercel, and records the path through evaluating", async () => {
    const intent = await outcomeOf(card());
    expect(intent.status).toBe("approved");
    expect(intent.decision?.outcome).toBe("approve");
    expect(intent.decision?.checks).toHaveLength(13);
    expect(checker.calls).toBe(1);
    expect(intent.mandateId).toBe("m_usd");
  });

  it("asks a person above $100", async () => {
    const intent = await outcomeOf(card({ amountMinor: 12_000n }));
    expect(intent.status).toBe("awaiting_approval");
  });

  it("blocks a merchant the mandate does not allow", async () => {
    const intent = await outcomeOf(card({ merchant: "casino.example" }));
    expect(intent.status).toBe("blocked");
    expect(intent.decision?.checks.find((c) => c.rule === "payee_allowed")?.code).toBe(
      "merchant_not_allowed",
    );
  });

  it("counts approved spend this month against the budget", async () => {
    // Different amounts, so none looks like a duplicate of another.
    for (let i = 0n; i < 4n; i++) await outcomeOf(card({ amountMinor: 9_000n + i })); // $360.06
    const intent = await outcomeOf(card({ amountMinor: 5_000n })); // would be $410.06 of $400
    expect(intent.status).toBe("blocked");
    expect(intent.decision?.checks.find((c) => c.rule === "period_budget")?.code).toBe(
      "over_period_budget",
    );
  });

  it("does not count blocked or pending requests against the budget", async () => {
    await outcomeOf(card({ merchant: "casino.example", amountMinor: 14_000n })); // blocked
    await outcomeOf(card({ amountMinor: 14_000n })); // awaiting approval
    expect((await outcomeOf(card({ amountMinor: 9_000n }))).status).toBe("approved");
  });
});

describe("SubmitSpendIntent: transfers and bills", () => {
  beforeEach(() => {
    world.mandates.push(riders());
    history({ payeeId: RIDER }, [ngn(350_000n), ngn(350_000n), ngn(350_000n)]);
    world.payees.push(
      createPayee({
        id: RIDER,
        workspaceId: WS,
        kind: "bank_account",
        label: "Rider: Emeka O.",
        tags: ["riders"],
        bankCode: "058",
        accountNumber: "0123456789",
        verifiedName: "EMEKA OKONKWO",
        status: "active",
        activeFrom: instant(Date.UTC(2026, 10, 20)),
        createdAt: instant(Date.UTC(2026, 10, 19)),
      }),
    );
  });

  const transfer = (over: Partial<SubmitCommand> = {}) =>
    card({
      rail: "transfer",
      currency: "NGN",
      amountMinor: 500_000n,
      merchant: null,
      payeeId: RIDER,
      ...over,
    });

  it("pays a saved rider within the mandate", async () => {
    const intent = await outcomeOf(transfer({ amountMinor: 350_000n }));
    expect(intent.status).toBe("approved");
    expect(intent.payeeId).toBe(RIDER);
    expect(intent.merchant).toBeNull();
  });

  it("sends the first payment to a payee to a person (rule 13)", async () => {
    world.personFacts.set(WS, { payeeHasSettled: false });
    const intent = await outcomeOf(transfer({ amountMinor: 350_000n }));
    expect(intent.status).toBe("awaiting_approval");
    expect(intent.decision?.checks.at(-1)).toMatchObject({
      rule: "needs_person",
      details: { first_payment: true },
    });
  });

  it("sends a payment at night to a person unless the mandate allows it (rule 13)", async () => {
    // NOW is 12:00 in Lagos; a night from 11:00 to 13:00 holds it.
    world.personFacts.set(WS, { allowNight: false, nightStarts: "11:00", nightEnds: "13:00" });
    expect((await outcomeOf(transfer({ amountMinor: 350_000n }))).status).toBe("awaiting_approval");
  });

  it("puts a pause after the rule 13 check", async () => {
    world.personFacts.set(WS, { payeeHasSettled: false });
    world.pauses.set(WS, { pausedUntil: null });
    const intent = await outcomeOf(transfer({ amountMinor: 350_000n }));
    expect(intent.decision?.checks.slice(-2).map((c) => c.rule)).toEqual([
      "needs_person",
      "workspace_paused",
    ]);
  });

  it("blocks a payee from another workspace as if it did not exist", async () => {
    world.payees[0] = {
      ...world.payees[0],
      workspaceId: OTHER_WS,
    } as (typeof world.payees)[number];
    const intent = await outcomeOf(transfer());
    expect(intent.status).toBe("blocked");
    expect(intent.decision?.checks.find((c) => c.rule === "payee_allowed")?.code).toBe(
      "payee_not_allowed",
    );
  });
});

describe("SubmitSpendIntent: a bill authorised ahead of time (unit 68)", () => {
  const SOON = instant(NOW + 60 * 60_000);
  const saved = (activeFrom = instant(Date.UTC(2026, 10, 20))) =>
    createPayee({
      id: RIDER,
      workspaceId: WS,
      kind: "bank_account",
      label: "Rider: Emeka O.",
      tags: ["riders"],
      bankCode: "058",
      accountNumber: "0123456789",
      verifiedName: "EMEKA OKONKWO",
      status: "active",
      activeFrom,
      createdAt: instant(Date.UTC(2026, 10, 19)),
    });
  const bill = (over: Partial<AuthorisedAhead> = {}, payment: Partial<SubmitCommand> = {}) =>
    card({
      rail: "transfer",
      currency: "NGN",
      amountMinor: 350_000n,
      merchant: null,
      payeeId: RIDER,
      preparedBy: "u-owner",
      authorised: { payTo: { payeeId: RIDER }, upToMinor: 350_000n, ...over },
      ...payment,
    });
  /** The same kind of payment, that nobody authorised ahead of time. */
  const oneOff = (over: Partial<SubmitCommand> = {}) =>
    card({
      rail: "transfer",
      currency: "NGN",
      amountMinor: 340_000n,
      merchant: null,
      payeeId: RIDER,
      ...over,
    });

  beforeEach(() => {
    world.mandates.push(riders());
    world.payees.push(saved());
  });

  it("rule 1: is paid when Claude can't answer; a one-off still waits", async () => {
    history({ payeeId: RIDER }, [ngn(350_000n)]);
    checker.answer = { result: "error", reason: null, model: null, cached: false };
    const intent = await outcomeOf(bill());
    expect(intent.status).toBe("approved");
    expect(intent.decision?.checks.find((c) => c.rule === "intent_match")?.code).toBe(
      "covered_by_authority",
    );
    expect((await outcomeOf(oneOff())).status).toBe("awaiting_approval");
  });

  it("rule 1: an answer Claude gives still counts", async () => {
    checker.answer = { result: "unclear", reason: "Not sure.", model: "m", cached: false };
    expect((await outcomeOf(bill())).status).toBe("awaiting_approval");
  });

  it("rule 3: above the approved amount it is not paid, whatever Claude does", async () => {
    checker.answer = { result: "timeout", reason: null, model: null, cached: false };
    expect((await outcomeOf(bill({ upToMinor: 349_999n }))).status).toBe("awaiting_approval");
  });

  it("rule 3: an owner who allows that one payment is enough, however unusual its size", async () => {
    history({ payeeId: RIDER }, [ngn(100_000n), ngn(100_000n), ngn(100_000n)]);
    const above = { upToMinor: 120_000n };
    const allowed = { rules: ["approval_threshold" as const], by: "u-owner" };
    const intent = await outcomeOf(bill({ ...above, ownerPass: allowed }));
    expect(intent.status).toBe("approved");
  });

  it("rule 2: a payee confirmed at set-up doesn't wait; without that it does", async () => {
    world.payees[0] = saved(SOON);
    expect((await outcomeOf(bill())).status).toBe("blocked");
    const intent = await outcomeOf(bill({ payeeConfirmedBy: "u-owner" }));
    expect(intent.status).toBe("approved");
  });

  it("covers bills whose amount changes, up to what the caller says is left", async () => {
    // A supplier's week: no repeating payment and no fixed amount (unit 65).
    checker.answer = { result: "timeout", reason: null, model: null, cached: false };
    const pay = (key: string, amountMinor: bigint, upToMinor: bigint) =>
      outcomeOf(
        bill({ upToMinor }, { idempotencyKey: key, amountMinor, task: "Tomatoes", reason: key }),
      );
    expect((await pay("supplier-1", 200_000n, 500_000n)).status).toBe("approved");
    expect((await pay("supplier-2", 300_000n, 300_000n)).status).toBe("approved");
    expect((await pay("supplier-3", 100_000n, 0n)).status).toBe("awaiting_approval");
  });

  it("refuses a payment to anyone but the payee a person authorised", async () => {
    for (const payTo of [{ payeeId: PayeeId("someone-else") }, { merchant: "vercel.com" }]) {
      await expect(submit(bill({ payTo }))).rejects.toThrow(/not to whom a person authorised/);
    }
  });

  it("rule 4: the set-up yes covers the first payment; night and new bank details still wait", async () => {
    world.personFacts.set(WS, { payeeHasSettled: false });
    expect((await outcomeOf(bill())).status).toBe("approved");
    world.personFacts.set(WS, { payeeHasSettled: false, bankChangedAt: NOW });
    const changed = await outcomeOf(bill({}, { amountMinor: 330_000n }));
    expect(changed.status).toBe("awaiting_approval");
    expect(changed.decision?.checks.at(-1)).toMatchObject({
      rule: "needs_person",
      details: {
        first_payment: false,
        bank_change_hold_until: new Date(NOW + 24 * 60 * 60_000).toISOString(),
      },
    });
  });
});

describe("SubmitSpendIntent: no authority", () => {
  it("blocks and records an agent that has never had a mandate", async () => {
    world.mandates = [];
    const intent = await outcomeOf(card());
    expect(intent.status).toBe("blocked");
    expect(intent.mandateId).toBeNull();
    expect(intent.decision?.checks.find((c) => c.rule === "mandate_active")?.code).toBe(
      "mandate_inactive",
    );
  });

  it("blocks when the newest mandate is revoked, without falling back", async () => {
    world.mandates = [infra(), infra({ id: MandateId("m_v2"), version: 2, revokedAt: NOW })];
    const intent = await outcomeOf(card());
    expect(intent.status).toBe("blocked");
    expect(intent.mandateId).toBe("m_v2");
  });

  it("judges by the started version while a newer one waits to start", async () => {
    world.mandates = [
      infra(),
      infra({ id: MandateId("m_v2"), version: 2, activeFrom: instant(NOW + 86_400_000) }),
    ];
    const intent = await outcomeOf(card());
    expect(intent.status).toBe("approved");
    expect(intent.mandateId).toBe("m_usd");
  });

  it("records and blocks a paused agent", async () => {
    world.agents.set(AGENT, { id: AGENT, status: "paused", workspaceId: WS });
    const intent = await outcomeOf(card());
    expect(intent.status).toBe("blocked");
  });
});

describe("SubmitSpendIntent: idempotency", () => {
  it("replays the same intent for the same key and body", async () => {
    const first = await outcomeOf(card({ idempotencyKey: "same" }));
    const again = await submit(card({ idempotencyKey: "same" }));
    expect(again).toEqual({ kind: "replayed", intent: first });
    expect(world.intents.filter((i) => i.idempotencyKey === "same")).toHaveLength(1);
  });

  it("refuses the same key with a different body", async () => {
    await outcomeOf(card({ idempotencyKey: "same" }));
    expect(await submit(card({ idempotencyKey: "same", requestHash: "b".repeat(64) }))).toEqual({
      kind: "key_reused",
    });
    expect(world.intents.filter((i) => i.idempotencyKey === "same")).toHaveLength(1);
  });

  it("creates one intent from many identical requests at once", async () => {
    const before = world.intents.length;
    const results = await Promise.all(
      Array.from({ length: 20 }, () => submit(card({ idempotencyKey: "burst" }))),
    );
    expect(results.filter((r) => r.kind === "created")).toHaveLength(1);
    // The rest arrive while the first is with Claude (202), or after (replay).
    expect(results.filter((r) => r.kind === "evaluating" || r.kind === "replayed")).toHaveLength(
      19,
    );
    expect(world.intents).toHaveLength(before + 1);
    expect(checker.calls).toBe(1);
  });

  it("keys are per agent: another agent may use the same key", async () => {
    const other = AgentId("agent_b");
    world.agents.set(other, { id: other, status: "active", workspaceId: WS });
    world.mandates.push(infra({ id: MandateId("m_b"), agentId: other }));
    await outcomeOf(card({ idempotencyKey: "shared" }));
    const r = await submit(
      card({ idempotencyKey: "shared", agent: { agentId: other, workspaceId: WS } }),
    );
    expect(r.kind).toBe("created");
  });
});

describe("SubmitSpendIntent: the API key's per-payment limit (ADR 0018, 4.1)", () => {
  const grant = (limitPerPaymentMinor: bigint | null): KeyGrant => ({
    keyId: "key_a",
    environment: "live",
    scopes: ["payments:create"],
    limitPerPaymentMinor,
    limitPerDayMinor: null,
    limitRequestsPerMinute: null,
  });
  const twentyDollarsInNaira = () => sellMinorFor(2_000n, fx.rateMicro);

  it("refuses a USD payment above the limit at today's rate, and records nothing", async () => {
    const before = world.intents.length;
    const limit = twentyDollarsInNaira() - 1n;
    const r = await submit(card({ key: grant(limit) }));
    expect(r).toEqual({
      kind: "key_limit",
      window: "payment",
      limitMinor: limit,
      amountMinor: twentyDollarsInNaira(),
    });
    expect(world.intents).toHaveLength(before);
    expect(checker.calls).toBe(0);
  });

  it("lets a payment at the limit go on to the engine", async () => {
    expect((await outcomeOf(card({ key: grant(twentyDollarsInNaira()) }))).status).toBe("approved");
  });

  it("has no say when the key sets no limit", async () => {
    expect((await outcomeOf(card({ key: grant(null) }))).status).toBe("approved");
  });

  it("with no usable rate, sends a USD payment on, where fx_rate asks a person", async () => {
    fx.answer = "throw";
    const intent = await outcomeOf(card({ key: grant(1n) }));
    expect(intent.status).toBe("awaiting_approval");
    expect(intent.decision?.checks.find((c) => c.rule === "fx_rate")?.outcome).toBe("review");
  });

  it("still replays an intent made before the limit was lowered", async () => {
    const first = await outcomeOf(card({ idempotencyKey: "before-limit", key: grant(null) }));
    const again = await submit(card({ idempotencyKey: "before-limit", key: grant(1n) }));
    expect(again).toEqual({ kind: "replayed", intent: first });
  });
});

describe("SubmitSpendIntent: the API key's per-day limit (ADR 0018, 4.1)", () => {
  const grant = (limitPerDayMinor: bigint | null, keyId = "key_a"): KeyGrant => ({
    keyId,
    environment: "live",
    scopes: ["payments:create"],
    limitPerPaymentMinor: null,
    limitPerDayMinor,
    limitRequestsPerMinute: null,
  });
  const twentyDollarsInNaira = () => sellMinorFor(2_000n, fx.rateMicro);
  // NOW is 12:00 in Lagos on 2 Dec; the Lagos day began at 23:00 UTC on 1 Dec.
  const LAGOS_MIDNIGHT = instant(Date.UTC(2026, 11, 1, 23, 0));

  /** An earlier payment by a key, straight into the world. */
  function earlier(
    amount: Money,
    over: { status?: IntentStatus; at?: number; keyId?: string | null } = {},
  ) {
    const id = IntentId(`earlier_${world.intents.length}`);
    world.intents.push({
      id,
      workspaceId: WS,
      agentId: AGENT,
      mandateId: MandateId("m_usd"),
      idempotencyKey: `earlier-${world.intents.length}`,
      requestHash: "0".repeat(64),
      rail: "transfer",
      amount,
      merchant: null,
      payeeId: RIDER,
      task: "Earlier payment",
      reason: "Earlier payment",
      status: over.status ?? "approved",
      decision: null,
      fx: null,
      createdAt: instant(over.at ?? LAGOS_MIDNIGHT),
      apiKeyId: over.keyId === undefined ? "key_a" : over.keyId,
    });
    return id;
  }

  it("records which key asked", async () => {
    const intent = await outcomeOf(card({ key: grant(null) }));
    expect(world.intents.find((i) => i.id === intent.id)?.apiKeyId).toBe("key_a");
  });

  it("refuses a payment that takes today's total above the limit, and records nothing", async () => {
    earlier(ngn(50_000n));
    earlier(ngn(30_000n), { status: "awaiting_approval" });
    const total = 80_000n + twentyDollarsInNaira();
    const before = world.intents.length;
    const r = await submit(card({ key: grant(total - 1n) }));
    expect(r).toEqual({
      kind: "key_limit",
      window: "day",
      limitMinor: total - 1n,
      amountMinor: total,
    });
    expect(world.intents).toHaveLength(before);
    expect(checker.calls).toBe(0);
  });

  it("lets a payment that reaches the limit exactly go on", async () => {
    earlier(ngn(50_000n));
    const r = await outcomeOf(card({ key: grant(50_000n + twentyDollarsInNaira()) }));
    expect(r.status).toBe("approved");
  });

  it("counts only this key, today in Lagos, and only payments that may still move money", async () => {
    earlier(ngn(9_000_000n), { at: LAGOS_MIDNIGHT - 1 });
    earlier(ngn(9_000_000n), { status: "blocked" });
    earlier(ngn(9_000_000n), { status: "rejected" });
    earlier(ngn(9_000_000n), { keyId: "key_b" });
    earlier(ngn(9_000_000n), { keyId: null });
    const r = await outcomeOf(card({ key: grant(twentyDollarsInNaira()) }));
    expect(r.status).toBe("approved");
  });

  it("counts a dollar payment with no quote at today's rate", async () => {
    earlier(usd(2_000n), { status: "awaiting_approval" });
    const r = await submit(card({ key: grant(2n * twentyDollarsInNaira() - 1n) }));
    expect(r).toMatchObject({ kind: "key_limit", window: "day" });
  });

  it("with no usable rate, sends a dollar payment on, where fx_rate asks a person", async () => {
    earlier(ngn(50_000n));
    fx.answer = "throw";
    const intent = await outcomeOf(card({ key: grant(50_000n) }));
    expect(intent.status).toBe("awaiting_approval");
  });

  it("refuses a naira payment over the day even with no rate", async () => {
    earlier(ngn(50_000n));
    fx.answer = "throw";
    const r = await submit(
      card({
        rail: "transfer",
        currency: "NGN",
        amountMinor: 1_000n,
        merchant: null,
        payeeId: RIDER,
        key: grant(50_500n),
      }),
    );
    expect(r).toEqual({
      kind: "key_limit",
      window: "day",
      limitMinor: 50_500n,
      amountMinor: 51_000n,
    });
  });
});

describe("SubmitSpendIntent: a paused workspace (rule 21)", () => {
  const pausedCheck = (intent: { decision?: { checks: readonly { rule: string }[] } | null }) =>
    intent.decision?.checks.at(-1)?.rule;

  it("sends a payment the agent could make alone to a person, with the pause as the last check", async () => {
    world.pauses.set(WS, { pausedUntil: null });
    const intent = await outcomeOf(card());
    expect(intent.status).toBe("awaiting_approval");
    expect(intent.decision?.checks).toHaveLength(14);
    expect(pausedCheck(intent)).toBe("workspace_paused");
  });

  it("keeps a block a block", async () => {
    world.pauses.set(WS, { pausedUntil: null });
    const intent = await outcomeOf(card({ merchant: "casino.example" }));
    expect(intent.status).toBe("blocked");
    expect(pausedCheck(intent)).toBe("workspace_paused");
  });

  it("ignores a timed pause that has ended", async () => {
    world.pauses.set(WS, { pausedUntil: instant(NOW - 1) });
    const intent = await outcomeOf(card());
    expect(intent.status).toBe("approved");
    expect(intent.decision?.checks).toHaveLength(13);
  });

  it("counts a timed pause still in force", async () => {
    world.pauses.set(WS, { pausedUntil: instant(NOW + 60_000) });
    expect((await outcomeOf(card())).status).toBe("awaiting_approval");
  });
});
