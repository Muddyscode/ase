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
  type Mandate,
  type Payee,
  type ProviderId,
} from "@ase/domain";
import { describe, expect, it } from "vitest";
import type { IntentTransaction, StoredIntent } from "../ports";
import type { ExecTransaction, ExecutionStore, IssuerAdapter, StoredCard } from "../rails/ports";
import {
  approveIntent,
  getBudget,
  listAgentPayees,
  payCheckout,
  type CheckoutDeps,
} from "./agent-tools";
import type { AgentViewStore, ApprovalStore, ApprovalTransaction, MerchantCheckout } from "./ports";

// Wednesday 2 December 2026, 12:00 in Lagos.
const NOW = instant(Date.UTC(2026, 11, 2, 11, 0));
const clock = { now: () => NOW };
const WS = WorkspaceId("ws_a");
const AGENT = AgentId("agent_a");
const agent = { agentId: AGENT, workspaceId: WS };
const usd = (minor: bigint) => Money.of(minor, "USD");
const ngn = (minor: bigint) => Money.of(minor, "NGN");

function cardMandate(overrides: Partial<Mandate> = {}): Mandate {
  return createMandate({
    id: MandateId("m1"),
    workspaceId: WS,
    agentId: AGENT,
    version: 2,
    purpose: "Keep our infrastructure paid",
    currency: "USD",
    period: "month",
    periodBudget: usd(40_000n),
    singlePaymentCap: usd(20_000n),
    approvalThreshold: usd(10_000n),
    payees: { card: { mode: "allow", merchants: ["vercel.com"] } },
    maxRequestsPerHour: 30,
    timeWindow: null,
    activeFrom: instant(Date.UTC(2026, 10, 1)),
    revokedAt: null,
    ...overrides,
  });
}

const naira = (): Mandate =>
  cardMandate({
    currency: "NGN",
    periodBudget: ngn(20_000_000n),
    singlePaymentCap: ngn(500_000n),
    approvalThreshold: ngn(400_000n),
    payees: {
      transfer: { payeeIds: [PayeeId("p_supplier")], tags: ["riders"] },
      bill: { payeeIds: [PayeeId("p_meter")], tags: [] },
    },
  });

const base = {
  workspaceId: WS,
  status: "active" as const,
  createdAt: instant(Date.UTC(2026, 10, 1)),
  activeFrom: instant(Date.UTC(2026, 10, 2)),
};
const bank = (id: string, label: string, tags: string[], extra: Partial<Payee> = {}): Payee =>
  createPayee({
    ...base,
    id: PayeeId(id),
    kind: "bank_account",
    label,
    tags,
    bankCode: "058",
    accountNumber: "0123456789",
    verifiedName: "EMEKA OKONKWO",
    ...extra,
  } as Payee);

function viewStore(
  m: Mandate | readonly Mandate[] | null,
  payees: Payee[] = [],
  committed = 0n,
  held = 0n,
) {
  const sets: readonly Mandate[] = m === null ? [] : Array.isArray(m) ? m : [m as Mandate];
  const store: AgentViewStore = {
    inWorkspace: (_ws, fn) =>
      fn({
        // One rule set per currency, as the database keeps them.
        mandateInForce: (_a, _now, currency) =>
          Promise.resolve(sets.find((x) => x.currency === currency) ?? null),
        spendInWindow: (_a, currency) =>
          Promise.resolve({
            committed: Money.of(committed, currency),
            awaitingApproval: Money.of(held, currency),
          }),
        payees: () => Promise.resolve(payees),
      }),
  };
  return store;
}

describe("getBudget", () => {
  const budgetOf = async (store: AgentViewStore, currency?: "NGN" | "USD") => {
    const out = await getBudget(store, clock)(agent, currency);
    return out.kind === "budget" ? out.view : null;
  };

  it("reads the period, what is committed and held, and what is left", async () => {
    const view = await budgetOf(viewStore(cardMandate(), [], 15_000n, 2_000n));
    expect(view?.budget.minor).toBe(40_000n);
    expect(view?.committed.minor).toBe(15_000n);
    expect(view?.awaitingApproval.minor).toBe(2_000n);
    expect(view?.remaining.minor).toBe(25_000n);
    expect(view?.active).toBe(true);
    expect(view?.window.start).toBeLessThanOrEqual(NOW);
    expect(view?.window.end).toBeGreaterThan(NOW);
  });

  it("never reports less than zero left, and none with no mandate", async () => {
    const over = await budgetOf(viewStore(cardMandate(), [], 50_000n));
    expect(over?.remaining.minor).toBe(0n);
    expect(await getBudget(viewStore(null), clock)(agent)).toEqual({ kind: "none" });
  });

  it("with a rule set in each currency, asks which rather than guess", async () => {
    const both = viewStore([naira(), cardMandate()]);
    expect(await getBudget(both, clock)(agent)).toEqual({
      kind: "currency_required",
      currencies: ["NGN", "USD"],
    });
    expect((await budgetOf(both, "NGN"))?.budget.currency).toBe("NGN");
    expect((await budgetOf(both, "USD"))?.budget.minor).toBe(40_000n);
  });

  it("names the currency asked for, even when the agent has the other one only", async () => {
    expect(await getBudget(viewStore(cardMandate()), clock)(agent, "NGN")).toEqual({
      kind: "none",
    });
  });
});

describe("listAgentPayees", () => {
  const meter = createPayee({
    ...base,
    id: PayeeId("p_meter"),
    kind: "biller",
    label: "Office meter",
    tags: [],
    billerId: "ikedc-prepaid",
    customerRef: "45012345678",
  });
  const payees: Payee[] = [
    bank("p_emeka", "Rider: Emeka", ["riders"]),
    bank("p_new", "Rider: New", ["riders"], { activeFrom: instant(NOW + 3_600_000) }),
    bank("p_off", "Rider: Gone", ["riders"], { status: "disabled" }),
    bank("p_other", "Landlord", ["rent"]),
    meter,
  ];

  it("shows only allowed, not disabled payees, with the last 4 digits only", async () => {
    const list = await listAgentPayees(viewStore(naira(), payees), clock)(agent);
    expect(list.map((p) => p.id)).toEqual(["p_meter", "p_emeka", "p_new"]);
    const text = JSON.stringify(list);
    expect(text).not.toContain("0123456789");
    expect(text).not.toContain("45012345678");
    expect(text).not.toContain("EMEKA OKONKWO");
    expect(list.find((p) => p.id === "p_emeka")?.last4).toBe("6789");
    expect(list.find((p) => p.id === "p_meter")?.last4).toBe("5678");
  });

  it("says when a payee is still cooling off", async () => {
    const list = await listAgentPayees(viewStore(naira(), payees), clock)(agent);
    expect(list.find((p) => p.id === "p_new")?.usableNow).toBe(false);
    expect(list.find((p) => p.id === "p_emeka")?.usableNow).toBe(true);
  });

  it("reads the naira rule set even when a dollar one exists", async () => {
    const list = await listAgentPayees(viewStore([cardMandate(), naira()], payees), clock)(agent);
    expect(list.map((p) => p.id)).toEqual(["p_meter", "p_emeka", "p_new"]);
  });

  it("shows nothing to a card-only mandate or with no mandate", async () => {
    expect(await listAgentPayees(viewStore(cardMandate(), payees), clock)(agent)).toEqual([]);
    expect(await listAgentPayees(viewStore(null, payees), clock)(agent)).toEqual([]);
  });
});

// --- Checkout -------------------------------------------------------------------

function intentOf(overrides: Partial<StoredIntent> = {}): StoredIntent {
  return {
    id: IntentId("i1"),
    agentId: AGENT,
    mandateId: MandateId("m1"),
    idempotencyKey: "k",
    requestHash: "h",
    rail: "card",
    amount: usd(2_000n),
    merchant: "vercel.com",
    payeeId: null,
    task: "Pay the Vercel invoice",
    reason: "Hosting",
    status: "card_issued",
    decision: { outcome: "approve", checks: [] },
    fx: null,
    createdAt: NOW,
    ...overrides,
  };
}

const CARD: StoredCard = {
  id: "c1",
  intentId: IntentId("i1"),
  mandateId: MandateId("m1"),
  issuerId: "mock-issuer-a" as ProviderId,
  cardRef: "ref1",
  last4: "4242",
  kind: "single_use",
  merchant: "vercel.com",
  limitMinor: 2_000n,
  status: "active",
  expiresAt: instant(NOW + 1_800_000),
};
const DETAILS = { number: "0000123412341234", expMonth: 12, expYear: 2026, cvc: "123" };

function checkoutWorld(
  intent: StoredIntent | null,
  approved: number | (() => number) = 0,
  supports = true,
) {
  const posted: unknown[] = [];
  let release: () => void = () => undefined;
  let signal: () => void = () => undefined;
  const entered = new Promise<void>((r) => (signal = r));
  const gate = { hold: false };
  const merchants: MerchantCheckout = {
    supports: (m) => supports && m === "vercel.com",
    async pay(_m, req) {
      posted.push(req);
      signal();
      if (gate.hold) await new Promise<void>((r) => (release = r));
      return { status: "paid", merchantRef: "INV-1" };
    },
  };
  const issuer = {
    id: "mock-issuer-a" as ProviderId,
    revealCard: () => Promise.resolve(DETAILS),
  } as unknown as IssuerAdapter;
  const intentTx = { findIntent: () => Promise.resolve(intent) } as unknown as IntentTransaction;
  const execTx = {
    liveCard: () => Promise.resolve(intent?.status === "card_issued" ? CARD : null),
    approvedCharges: () => Promise.resolve(typeof approved === "number" ? approved : approved()),
  } as unknown as ExecTransaction;
  const deps: CheckoutDeps = {
    intents: { inWorkspace: (_ws, fn) => fn(intentTx) },
    execution: {
      inWorkspace: <T>(_ws: WorkspaceId, fn: (tx: ExecTransaction) => Promise<T>) => fn(execTx),
    } as unknown as ExecutionStore,
    rails: { issuers: [issuer], transfers: [], billers: [] },
    merchants,
  };
  return { deps, posted, gate, entered, release: () => release() };
}

describe("payCheckout", () => {
  it("posts the card to the registered checkout once, and never returns it", async () => {
    const w = checkoutWorld(intentOf());
    const out = await payCheckout(w.deps)(agent, "i1", "INV-2026-12");
    expect(out).toEqual({ kind: "paid", merchantRef: "INV-1" });
    expect(w.posted).toHaveLength(1);
    expect(JSON.stringify(out)).not.toContain(DETAILS.number);
  });

  it("posts nothing once a charge was approved", async () => {
    const w = checkoutWorld(intentOf(), 1);
    expect(await payCheckout(w.deps)(agent, "i1", "INV")).toEqual({ kind: "already_paid" });
    expect(w.posted).toHaveLength(0);
  });

  it("reads the charges again under the guard, so a call that just finished wins", async () => {
    let reads = 0;
    // The first read sees no charge; by the second, another call has been paid.
    const w = checkoutWorld(intentOf(), () => (reads++ === 0 ? 0 : 1));
    expect(await payCheckout(w.deps)(agent, "i1", "INV")).toEqual({ kind: "already_paid" });
    expect(w.posted).toHaveLength(0);
  });

  it("refuses what is not a card ready to pay", async () => {
    const pay = (i: StoredIntent | null) => payCheckout(checkoutWorld(i).deps)(agent, "i1", "X");
    expect(await pay(null)).toEqual({ kind: "not_found" });
    expect(await pay(intentOf({ rail: "transfer", merchant: null }))).toEqual({
      kind: "not_card",
    });
    expect(await pay(intentOf({ status: "awaiting_approval" }))).toEqual({
      kind: "not_payable",
      status: "awaiting_approval",
    });
  });

  it("refuses a merchant with no registered checkout", async () => {
    const w = checkoutWorld(intentOf(), 0, false);
    expect(await payCheckout(w.deps)(agent, "i1", "X")).toEqual({
      kind: "no_checkout",
      merchant: "vercel.com",
    });
    expect(w.posted).toHaveLength(0);
  });

  it("answers in_progress to a second call while the first is running", async () => {
    const w = checkoutWorld(intentOf());
    w.gate.hold = true;
    const pay = payCheckout(w.deps);
    const first = pay(agent, "i1", "X");
    await w.entered;
    expect(await pay(agent, "i1", "X")).toEqual({ kind: "in_progress" });
    w.release();
    expect((await first).kind).toBe("paid");
    expect(w.posted).toHaveLength(1);
  });
});

// --- Approval -------------------------------------------------------------------

function approvalWorld(
  intent: StoredIntent,
  opts: {
    committed?: bigint;
    approver?: boolean;
    mandateId?: string;
    agent?: "active" | "paused";
    payee?: Payee | null;
  } = {},
) {
  const state = { intent, written: [] as { userId: string; note: string | null }[] };
  const tx: ApprovalTransaction = {
    findIntentById: () => Promise.resolve(state.intent),
    lockAgent: () => Promise.resolve({ id: AGENT, status: opts.agent ?? "active" }),
    findPayee: () => Promise.resolve(opts.payee ?? null),
    mandateInForce: () =>
      Promise.resolve({ ...cardMandate(), id: MandateId(opts.mandateId ?? "m1") }),
    committedSpend: (_a, currency) => Promise.resolve(Money.of(opts.committed ?? 0n, currency)),
    isApprover: () => Promise.resolve(opts.approver ?? true),
    approve: (_id, _d, userId, note) => {
      if (state.intent.status !== "awaiting_approval") return Promise.resolve(false);
      state.intent = { ...state.intent, status: "approved" };
      state.written.push({ userId, note });
      return Promise.resolve(true);
    },
  };
  const store: ApprovalStore = { inWorkspace: (_ws, fn) => fn(tx) };
  return { store, state };
}

const USER = "6f1c2c0e-0000-4000-8000-000000000001";
const held = () => intentOf({ status: "awaiting_approval" });
const locked = () => Promise.resolve({ kind: "already_locked" as const, quote: {} as never });

describe("approveIntent", () => {
  it("approves with a human decision and the person's note", async () => {
    const w = approvalWorld(held());
    const out = await approveIntent({ store: w.store, clock, relock: locked })(
      WS,
      "i1",
      USER,
      "Invoice checked",
    );
    expect(out.kind).toBe("approved");
    expect(w.state.written).toEqual([{ userId: USER, note: "Invoice checked" }]);
  });

  it("refuses someone who is not an owner or approver", async () => {
    const w = approvalWorld(held(), { approver: false });
    const out = await approveIntent({ store: w.store, clock, relock: locked })(
      WS,
      "i1",
      USER,
      null,
    );
    expect(out).toEqual({ kind: "not_an_approver" });
    expect(w.state.intent.status).toBe("awaiting_approval");
  });

  it("checks the budget again: over it, nothing changes", async () => {
    const w = approvalWorld(held(), { committed: 39_000n });
    const out = await approveIntent({ store: w.store, clock, relock: locked })(
      WS,
      "i1",
      USER,
      null,
    );
    expect(out.kind).toBe("over_budget");
    expect(w.state.intent.status).toBe("awaiting_approval");
  });

  it("does not approve a card whose price moved; the person decides again", async () => {
    const w = approvalWorld(held());
    const moved = () =>
      Promise.resolve({ kind: "rate_moved" as const, quote: {} as never, decision: {} as never });
    const out = await approveIntent({ store: w.store, clock, relock: moved })(WS, "i1", USER, null);
    expect(out.kind).toBe("price_changed");
    expect(w.state.written).toEqual([]);
  });

  it("refuses when the mandate changed after the hold", async () => {
    const w = approvalWorld(held(), { mandateId: "m2" });
    const out = await approveIntent({ store: w.store, clock, relock: locked })(
      WS,
      "i1",
      USER,
      null,
    );
    expect(out).toEqual({ kind: "mandate_changed" });
    expect(w.state.written).toEqual([]);
  });

  it("does not relock the price for someone who cannot approve", async () => {
    const w = approvalWorld(held(), { approver: false });
    let relocks = 0;
    const counting = () => {
      relocks += 1;
      return locked();
    };
    const out = await approveIntent({ store: w.store, clock, relock: counting })(
      WS,
      "i1",
      USER,
      null,
    );
    expect(out).toEqual({ kind: "not_an_approver" });
    expect(relocks).toBe(0);
  });

  it("refuses an intent that is not waiting for a person", async () => {
    const w = approvalWorld(intentOf({ status: "blocked" }));
    const out = await approveIntent({ store: w.store, clock, relock: locked })(
      WS,
      "i1",
      USER,
      null,
    );
    expect(out).toEqual({ kind: "not_awaiting_approval", status: "blocked" });
  });
});
