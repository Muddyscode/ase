/**
 * Unit 7 (ADR 0008) through the use cases: every card decision carries a
 * quote, locked when approved; expired quotes are never locked; a rate that
 * moves beyond the workspace's tolerance sends the payment back to a person.
 */
import {
  AgentId,
  IntentId,
  MandateId,
  Money,
  QUOTE_TTL_MS,
  WorkspaceId,
  createMandate,
  instant,
  type FxUnavailableReason,
  type Instant,
} from "@ase/domain";
import { beforeEach, describe, expect, it } from "vitest";
import {
  fakeChecker,
  fakeFx,
  fakeHasher,
  manualTimer,
  memoryStore,
  memoryWorld,
  type MemoryWorld,
} from "../test-support/memory-store";
import type { StoredIntent } from "../ports";
import { getSpendIntent } from "../intents/get-spend-intent";
import { submitSpendIntent, type SubmitCommand } from "../intents/submit-spend-intent";
import { relockFxQuote } from "./relock-fx-quote";

const NOW = Date.UTC(2026, 11, 2, 11, 0);
const WS = WorkspaceId("ws_a");
const AGENT = AgentId("agent_a");
const usd = (m: bigint) => Money.of(m, "USD");
const N1600 = 160_000_000_000n;

let world: MemoryWorld;
let now: number;
let fx: ReturnType<typeof fakeFx>;
let checker: ReturnType<typeof fakeChecker>;
let timer: ReturnType<typeof manualTimer>;
let submit: ReturnType<typeof submitSpendIntent>;
let relock: ReturnType<typeof relockFxQuote>;
let logged: FxUnavailableReason[];

const clock = { now: (): Instant => instant(now) };

beforeEach(() => {
  world = memoryWorld();
  world.agents.set(AGENT, { id: AGENT, status: "active", workspaceId: WS });
  world.mandates.push(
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
    }),
  );
  // Three earlier $20 payments to Vercel, so the anomaly checks pass.
  for (let i = 0; i < 3; i++) {
    world.intents.push({
      id: IntentId(`history_${i}`),
      workspaceId: WS,
      agentId: AGENT,
      mandateId: MandateId("m_usd"),
      idempotencyKey: `history-${i}`,
      requestHash: "0".repeat(64),
      rail: "card",
      amount: usd(2_000n),
      merchant: "vercel.com",
      payeeId: null,
      task: "Earlier",
      reason: "Earlier",
      status: "approved",
      decision: null,
      fx: null,
      createdAt: instant(Date.UTC(2026, 10, 20)),
    });
  }
  now = NOW;
  fx = fakeFx(clock.now);
  checker = fakeChecker();
  timer = manualTimer();
  logged = [];
  const store = memoryStore(world);
  const onFxUnavailable = (r: FxUnavailableReason) => logged.push(r);
  submit = submitSpendIntent({
    store,
    clock,
    checker,
    hasher: fakeHasher,
    timer,
    fx,
    onFxUnavailable,
  });
  relock = relockFxQuote({ store, clock, fx, timer, onFxUnavailable });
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

async function created(cmd: SubmitCommand): Promise<StoredIntent> {
  const r = await submit(cmd);
  if (r.kind !== "created") throw new Error(`expected created, got ${r.kind}`);
  return r.intent;
}

const fxCheck = (intent: StoredIntent) => intent.decision?.checks.find((c) => c.rule === "fx_rate");

/** $120.00 is over the $100.00 approval threshold: a person decides. */
const reviewed = () => created(card({ amountMinor: 12_000n }));

async function until(ready: () => boolean): Promise<void> {
  for (let i = 0; i < 10_000; i++) {
    if (ready()) return;
    await Promise.resolve();
  }
  throw new Error("condition never became true");
}

describe("submit: a quote with every card decision", () => {
  it("an approval writes a quote already locked, at the moment of the decision", async () => {
    const intent = await created(card());
    expect(intent.status).toBe("approved");
    expect(intent.fx).toMatchObject({
      rateMicro: N1600,
      sell: Money.of(3_200_000n, "NGN"),
      buy: usd(2_000n),
      source: "fake",
      quotedAt: NOW,
      expiresAt: NOW + QUOTE_TTL_MS,
      lockedAt: NOW,
    });
    expect(fxCheck(intent)).toMatchObject({ outcome: "pass", code: null });
    expect(fx.calls).toBe(1);
  });

  it("a review writes the quote unlocked: it shows the cost and fixes the reference rate", async () => {
    const intent = await reviewed();
    expect(intent.status).toBe("awaiting_approval");
    expect(intent.fx?.lockedAt).toBeNull();
    expect(intent.fx?.sell).toEqual(Money.of(19_200_000n, "NGN"));
  });

  it("a block writes no quote", async () => {
    const intent = await created(card({ merchant: "casino.example" }));
    expect(intent.status).toBe("blocked");
    expect(intent.fx).toBeNull();
    expect(fxCheck(intent)).toMatchObject({ outcome: "pass", details: { checked: false } });
  });

  it("a block by the intent check also writes no quote", async () => {
    checker.answer = { result: "inconsistent", reason: "No.", model: "m", cached: false };
    const intent = await created(card());
    expect(intent.status).toBe("blocked");
    expect(intent.fx).toBeNull();
  });

  it("a cached intent check also locks the quote, in the one transaction", async () => {
    await created(card());
    const second = await created(card({ amountMinor: 2_100n }));
    expect(checker.calls).toBe(1);
    expect(second.status).toBe("approved");
    expect(second.fx?.lockedAt).toBe(NOW);
    expect(second.fx?.sell).toEqual(Money.of(3_360_000n, "NGN"));
  });

  it("a replay returns the stored quote", async () => {
    const cmd = card();
    const first = await created(cmd);
    const again = await submit(cmd);
    if (again.kind !== "replayed") throw new Error(again.kind);
    expect(again.intent.fx).toEqual(first.fx);
    expect(world.quotes).toHaveLength(1);
  });

  it.each([
    [
      "the provider throws",
      (): void => {
        fx.answer = "throw";
      },
      "error",
    ],
    [
      "the rate is zero",
      (): void => {
        fx.rateMicro = 0n;
      },
      "not_positive",
    ],
    [
      "the rate is two minutes old",
      (): void => {
        fx.asOf = () => instant(now - 120_000);
      },
      "stale",
    ],
    [
      "the rate is from the future",
      (): void => {
        fx.asOf = () => instant(now + 1);
      },
      "future",
    ],
    [
      "the source is empty",
      (): void => {
        fx.source = "";
      },
      "bad_source",
    ],
  ] as const)("no usable rate (%s) is review, never approve", async (_name, breakIt, reason) => {
    breakIt();
    const intent = await created(card());
    expect(intent.status).toBe("awaiting_approval");
    expect(intent.fx).toBeNull();
    expect(fxCheck(intent)).toMatchObject({
      outcome: "review",
      code: "fx_rate_unavailable",
      details: { reason },
    });
    expect(logged).toEqual([reason]);
  });

  it("a provider that hangs is cut off by the timer: review", async () => {
    fx.answer = "hang";
    const pending = submit(card());
    await until(() => timer.pending > 0);
    timer.fire();
    const r = await pending;
    if (r.kind !== "created") throw new Error(r.kind);
    expect(r.intent.status).toBe("awaiting_approval");
    expect(fxCheck(r.intent)).toMatchObject({ details: { reason: "timeout" } });
  });

  it("the rate is read once, before transaction 1, even while Claude is slow", async () => {
    let release = () => undefined as void;
    checker.gate = () => new Promise<void>((r) => (release = r));
    const pending = submit(card());
    await until(() => checker.calls >= 1);
    expect(fx.calls).toBe(1);
    now = NOW + 1_000;
    release();
    const r = await pending;
    if (r.kind !== "created") throw new Error(r.kind);
    // Quoted when the decision was written, from the rate read before.
    expect(r.intent.fx?.quotedAt).toBe(NOW + 1_000);
    expect(r.intent.fx?.rateAsOf).toBe(NOW);
    expect(fx.calls).toBe(1);
  });

  it("a stuck card intent finished on read is review with no quote", async () => {
    world.intents.push({
      id: IntentId("stuck"),
      workspaceId: WS,
      agentId: AGENT,
      mandateId: MandateId("m_usd"),
      idempotencyKey: "stuck-key",
      requestHash: "a".repeat(64),
      rail: "card",
      amount: usd(2_000n),
      merchant: "vercel.com",
      payeeId: null,
      task: "t",
      reason: "r",
      status: "evaluating",
      decision: null,
      fx: null,
      createdAt: instant(NOW),
    });
    now = NOW + 60_000;
    const done = await getSpendIntent(memoryStore(world), clock)(
      { agentId: AGENT, workspaceId: WS },
      "stuck",
    );
    expect(done?.status).toBe("awaiting_approval");
    expect(done?.fx).toBeNull();
    expect(fxCheck(done as StoredIntent)).toMatchObject({ details: { reason: "not_quoted" } });
    // "not quoted" is how a stuck intent ends, not a provider fault: nothing logged.
    expect(logged).toEqual([]);
  });
});

describe("relock: expired quotes are rejected (the done-when)", () => {
  it("locks the newest quote while it is still within its 60 s, without re-quoting", async () => {
    const intent = await reviewed();
    now = NOW + QUOTE_TTL_MS; // exactly at expires_at: still lockable
    const r = await relock(WS, intent.id);
    expect(r).toMatchObject({ kind: "locked", requoted: false, quote: { lockedAt: now } });
    expect(world.quotes).toHaveLength(1);
  });

  it("never locks an expired quote: one millisecond late, it writes a fresh one", async () => {
    const intent = await reviewed();
    now = NOW + QUOTE_TTL_MS + 1;
    const r = await relock(WS, intent.id);
    if (r.kind !== "locked") throw new Error(r.kind);
    expect(r.requoted).toBe(true);
    expect(world.quotes).toHaveLength(2);
    expect(world.quotes[0]?.lockedAt).toBeNull(); // the expired one stays as it was
    expect(world.quotes[1]).toMatchObject({ lockedAt: now, quotedAt: now });
    // The intent now shows the locked quote.
    const after = world.intents.find((i) => i.id === intent.id);
    expect(after?.status).toBe("awaiting_approval");
  });

  it("refuses a second lock", async () => {
    const intent = await reviewed();
    await relock(WS, intent.id);
    const again = await relock(WS, intent.id);
    expect(again.kind).toBe("already_locked");
    expect(world.quotes.filter((q) => q.lockedAt !== null)).toHaveLength(1);
  });

  it("holds a second approver to the first one's price while the rate stays close, and stops once it moves", async () => {
    const intent = await reviewed();
    await relock(WS, intent.id);
    now = NOW + 60 * 60_000; // the second yes comes an hour later
    expect((await relock(WS, intent.id)).kind).toBe("already_locked");
    fx.rateMicro = (N1600 * 110n) / 100n;
    expect((await relock(WS, intent.id)).kind).toBe("locked_price_moved");
    expect(world.quotes.filter((q) => q.lockedAt !== null)).toHaveLength(1);
  });

  it("an approved intent is already locked; transfers and unknown intents are refused", async () => {
    const approved = await created(card());
    expect((await relock(WS, approved.id)).kind).toBe("already_locked");
    expect((await relock(WS, IntentId("nope"))).kind).toBe("not_found");
    expect((await relock(WorkspaceId("ws_other"), approved.id)).kind).toBe("not_found");
  });

  it("a blocked card intent is not awaiting approval", async () => {
    const blocked = await created(card({ merchant: "casino.example" }));
    expect(await relock(WS, blocked.id)).toEqual({
      kind: "not_awaiting_approval",
      status: "blocked",
    });
  });
});

describe("relock: tolerance triggers review (the done-when)", () => {
  // Reference N1,600.00; 2% is N32.00 either way.
  it.each([
    ["exactly 2% up", 163_200_000_000n, "locked"],
    ["exactly 2% down", 156_800_000_000n, "locked"],
    ["just over 2% up", 163_200_000_001n, "rate_moved"],
    ["just over 2% down", 156_799_999_999n, "rate_moved"],
  ] as const)("%s: %s", async (_name, rate, kind) => {
    const intent = await reviewed();
    now = NOW + 10 * 60_000;
    fx.rateMicro = rate;
    const r = await relock(WS, intent.id);
    expect(r.kind).toBe(kind);
  });

  it("beyond tolerance: a new unlocked quote, and a new engine decision that says why", async () => {
    const intent = await reviewed();
    const decisionsBefore = world.decisions.length;
    now = NOW + 10 * 60_000;
    fx.rateMicro = 170_000_000_000n; // N1,700.00, 6.25% up
    const r = await relock(WS, intent.id);
    if (r.kind !== "rate_moved") throw new Error(r.kind);
    expect(r.quote.lockedAt).toBeNull();
    expect(r.quote.sell).toEqual(Money.of(20_400_000n, "NGN"));
    expect(r.decision.outcome).toBe("review");
    expect(r.decision.checks.find((c) => c.rule === "fx_rate")).toMatchObject({
      outcome: "review",
      code: "fx_rate_moved",
      details: {
        reference_rate_micro: "160000000000",
        rate_micro: "170000000000",
        tolerance_bps: 200,
      },
    });
    expect(world.decisions).toHaveLength(decisionsBefore + 1);
    expect(world.quotes.every((q) => q.lockedAt === null)).toBe(true);
  });

  it("compares with the first quote, so re-quotes cannot walk the price away (A11)", async () => {
    const intent = await reviewed(); // first quote: N1,600.00
    now = NOW + 10 * 60_000;
    fx.rateMicro = 163_300_000_000n; // N1,633.00: 2.06% up, beyond 2%
    expect((await relock(WS, intent.id)).kind).toBe("rate_moved");
    now += 10 * 60_000;
    fx.rateMicro = 164_000_000_000n; // N1,640.00: 0.43% from the last quote, 2.5% from the first
    expect((await relock(WS, intent.id)).kind).toBe("rate_moved");
    now += 10 * 60_000;
    fx.rateMicro = 161_000_000_000n; // N1,610.00: back within 2% of the first
    expect((await relock(WS, intent.id)).kind).toBe("locked");
  });

  it("a second relock within 60 s never locks the moved price on its own (review R1)", async () => {
    const intent = await reviewed();
    now = NOW + 10 * 60_000;
    fx.rateMicro = 170_000_000_000n;
    const moved = await relock(WS, intent.id);
    expect(moved.kind).toBe("rate_moved");
    // A double-click, a retry: the same request again, a second later.
    now += 1_000;
    expect((await relock(WS, intent.id)).kind).toBe("rate_moved");
    expect(world.quotes.every((q) => q.lockedAt === null)).toBe(true);
  });

  it("the person can accept the moved price: that exact quote locks while it is fresh", async () => {
    const intent = await reviewed();
    now = NOW + 10 * 60_000;
    fx.rateMicro = 170_000_000_000n;
    const moved = await relock(WS, intent.id);
    if (moved.kind !== "rate_moved") throw new Error(moved.kind);
    // A different id is not a confirmation.
    now += 1_000;
    expect((await relock(WS, intent.id, { confirmedQuoteId: "quote_other" })).kind).toBe(
      "rate_moved",
    );
    const accepted = await relock(WS, intent.id, { confirmedQuoteId: moved.quote.id });
    expect(accepted).toMatchObject({ kind: "locked", requoted: false });
    expect(world.quotes.filter((q) => q.lockedAt !== null)).toHaveLength(1);
    expect(world.quotes.find((q) => q.lockedAt !== null)?.rateMicro).toBe(170_000_000_000n);
  });

  it("an accepted quote that has expired is never locked: the fresh price is judged again", async () => {
    const intent = await reviewed();
    now = NOW + 10 * 60_000;
    fx.rateMicro = 170_000_000_000n;
    const moved = await relock(WS, intent.id);
    if (moved.kind !== "rate_moved") throw new Error(moved.kind);
    now += QUOTE_TTL_MS + 1;
    const r = await relock(WS, intent.id, { confirmedQuoteId: moved.quote.id });
    expect(r.kind).toBe("rate_moved");
    expect(world.quotes.every((q) => q.lockedAt === null)).toBe(true);
  });

  it("a clock a few ms behind the quote's own never fails the lock (review R2)", async () => {
    const intent = await reviewed();
    now = NOW - 5; // this instance's clock is 5 ms behind the one that quoted
    const r = await relock(WS, intent.id);
    expect(r).toMatchObject({ kind: "locked", requoted: false, quote: { lockedAt: NOW } });
  });

  it("a tolerance of 0 reviews any move at all", async () => {
    world.toleranceBps.set(WS, 0);
    const intent = await reviewed();
    now = NOW + 10 * 60_000;
    fx.rateMicro = N1600 + 1n;
    expect((await relock(WS, intent.id)).kind).toBe("rate_moved");
  });

  it("no usable rate: nothing locked, a decision records why", async () => {
    const intent = await reviewed();
    now = NOW + 10 * 60_000;
    fx.answer = "throw";
    const r = await relock(WS, intent.id);
    expect(r).toMatchObject({ kind: "rate_unavailable", reason: "error" });
    expect(world.quotes.every((q) => q.lockedAt === null)).toBe(true);
    expect(logged).toEqual(["error"]);
  });

  it("no first quote (rate down at decision time): the fresh rate is locked", async () => {
    fx.answer = "throw";
    const intent = await created(card());
    expect(intent.fx).toBeNull();
    fx.answer = "rate";
    now = NOW + 10 * 60_000;
    const r = await relock(WS, intent.id);
    expect(r).toMatchObject({ kind: "locked", requoted: true });
  });
});
