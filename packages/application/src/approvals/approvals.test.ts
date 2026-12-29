import {
  AgentId,
  IntentId,
  MandateId,
  Money,
  WorkspaceId,
  createMandate,
  instant,
  type Answerer,
  PayeeId,
  type Mandate,
  type Payee,
} from "@ase/domain";
import { describe, expect, it } from "vitest";
import type { RelockResult } from "../fx/relock-fx-quote";
import type { Member } from "../member/ports";
import type { StoredIntent } from "../ports";
import {
  DEFAULT_DECLINE_MESSAGE,
  answerPayment,
  listApprovals,
  type SessionTimes,
} from "./approvals";
import type {
  ApprovalsStore,
  ApprovalsTransaction,
  HeldPaymentRecord,
  StoredAnswer,
} from "./ports";

const NOW = instant(Date.UTC(2026, 11, 2, 11, 0));
const clock = { now: () => NOW };
const WS = WorkspaceId("ws_a");
const AGENT = AgentId("agent_a");
const ngn = (minor: bigint) => Money.of(minor, "NGN");
const usd = (minor: bigint) => Money.of(minor, "USD");
const MAX = 500_000_000n; // ₦5,000,000

const OWNER = "00000000-0000-4000-8000-000000000001";
const APPROVER = "00000000-0000-4000-8000-000000000002";
const SMALL = "00000000-0000-4000-8000-000000000003";
const DEV = "00000000-0000-4000-8000-000000000004";

const people: Record<string, Answerer> = {
  [OWNER]: { userId: OWNER, role: "owner", limitMinor: null },
  [APPROVER]: { userId: APPROVER, role: "approver", limitMinor: 2_000_000_000n },
  [SMALL]: { userId: SMALL, role: "approver", limitMinor: 10_000_000n },
  [DEV]: { userId: DEV, role: "developer", limitMinor: null },
};
const member = (userId: string): Member => ({
  userId,
  workspaceId: WS,
  role: people[userId]?.role ?? "developer",
});

const mandate: Mandate = createMandate({
  id: MandateId("m1"),
  workspaceId: WS,
  agentId: AGENT,
  version: 1,
  purpose: "Pay suppliers",
  currency: "NGN",
  period: "month",
  periodBudget: ngn(5_000_000_000n),
  singlePaymentCap: ngn(2_000_000_000n),
  approvalThreshold: ngn(1_000_000n),
  payees: { transfer: { payeeIds: [], tags: ["riders"] } },
  maxRequestsPerHour: 30,
  timeWindow: null,
  activeFrom: instant(Date.UTC(2026, 10, 1)),
  revokedAt: null,
});

function held(
  id: string,
  amount: Money,
  extra: Partial<HeldPaymentRecord> = {},
): HeldPaymentRecord {
  const intent: StoredIntent = {
    id: IntentId(id),
    agentId: AGENT,
    mandateId: MandateId("m1"),
    idempotencyKey: id,
    requestHash: "h",
    rail: amount.currency === "USD" ? "card" : "transfer",
    amount,
    merchant: amount.currency === "USD" ? "vercel.com" : null,
    payeeId: null,
    task: "Pay",
    reason: "Because",
    status: "awaiting_approval",
    decision: { outcome: "review", checks: [] },
    fx: null,
    createdAt: NOW,
  };
  return {
    intent,
    agentName: "Ops agent",
    preparedBy: null,
    nairaMinor: amount.currency === "NGN" ? amount.minor : null,
    quotedNairaMinor: amount.currency === "NGN" ? amount.minor : null,
    answers: [],
    ...extra,
  };
}

/** In memory, with each transaction rolled back when it throws. */
function world(
  payments: HeldPaymentRecord[],
  opts: {
    mandateId?: string;
    currency?: "NGN" | "USD";
    agent?: "active" | "paused";
    payee?: Payee | null;
  } = {},
) {
  let state = new Map(payments.map((p) => [String(p.intent.id), p]));
  const rejected: { id: string; reason: string }[] = [];
  const signedAt: number[] = [];
  const store: ApprovalsStore = {
    async inWorkspace(_ws, fn) {
      const draft = new Map(state);
      const set = (
        id: string,
        change: Partial<HeldPaymentRecord>,
        intent?: Partial<StoredIntent>,
      ) => {
        const p = draft.get(id);
        if (p === undefined) throw new Error("no payment");
        draft.set(id, { ...p, ...change, intent: { ...p.intent, ...intent } });
      };
      const tx: ApprovalsTransaction = {
        findIntentById: (id) => Promise.resolve(draft.get(String(id))?.intent ?? null),
        lockAgent: () => Promise.resolve({ id: AGENT, status: opts.agent ?? "active" }),
        findPayee: () => Promise.resolve(opts.payee ?? null),
        mandateInForce: () =>
          Promise.resolve(
            opts.currency === "USD"
              ? createMandate({
                  ...mandate,
                  id: MandateId(opts.mandateId ?? "m1"),
                  currency: "USD",
                  periodBudget: usd(1_000_000n),
                  singlePaymentCap: usd(500_000n),
                  approvalThreshold: usd(10_000n),
                  payees: { card: { mode: "allow", merchants: ["vercel.com"] } },
                })
              : { ...mandate, id: MandateId(opts.mandateId ?? "m1") },
          ),
        committedSpend: (_a, currency) => Promise.resolve(Money.zero(currency)),
        isApprover: (u) =>
          Promise.resolve(people[u]?.role === "owner" || people[u]?.role === "approver"),
        approve: (id, decision) => {
          set(String(id), {}, { status: "approved", decision });
          return Promise.resolve(true);
        },
        answerer: (u) => Promise.resolve(people[u] ?? null),
        singleApproverMax: () => Promise.resolve(MAX),
        held: (id) => Promise.resolve(draft.get(String(id)) ?? null),
        waiting: (limit, after) => {
          const all = [...draft.values()].filter((p) => p.intent.status === "awaiting_approval");
          const from = after === null ? 0 : all.findIndex((p) => p.intent.id === after) + 1;
          return Promise.resolve(all.slice(from, from + limit));
        },
        addAnswer: (a) => {
          const p = draft.get(String(a.intentId));
          if (p === undefined) throw new Error("no payment");
          signedAt.push(a.signedInAt);
          const row: StoredAnswer = { ...a, createdAt: NOW };
          set(String(a.intentId), { answers: [...p.answers, row] });
          return Promise.resolve();
        },
        reject: (id, decision, _u, reason) => {
          rejected.push({ id: String(id), reason });
          set(String(id), {}, { status: "rejected", decision });
          return Promise.resolve(true);
        },
      };
      const out = await fn(tx);
      state = draft;
      return out;
    },
  };
  const relocks: string[] = [];
  let relockAnswer: RelockResult["kind"] = "locked";
  const deps = {
    store,
    clock,
    relock: (_ws: WorkspaceId, id: IntentId): Promise<RelockResult> => {
      relocks.push(String(id));
      // Locking sets the price the rules read.
      const p = state.get(String(id));
      if (p !== undefined && relockAnswer === "locked") {
        state.set(String(id), { ...p, nairaMinor: 160_000_000n });
      }
      return Promise.resolve({ kind: relockAnswer } as RelockResult);
    },
  };
  return {
    deps,
    state: () => state,
    rejected,
    signedAt,
    relocks,
    failRelock: (k: RelockResult["kind"]) => (relockAnswer = k),
  };
}

const fresh: SessionTimes = { signedInAt: instant(NOW - 60_000), issuedAt: instant(NOW - 60_000) };
const stale: SessionTimes = { signedInAt: null, issuedAt: instant(NOW - 60_000) };

describe("listApprovals", () => {
  it("shows each person only what they can approve now", async () => {
    const w = world([
      held("small", ngn(5_000_000n)),
      held("big", ngn(900_000_000n)),
      held("mine", ngn(5_000_000n), { preparedBy: APPROVER }),
    ]);
    const list = (u: string) => listApprovals(w.deps)(member(u));
    const ids = async (u: string) => {
      const out = await list(u);
      return out.kind === "listed" ? out.items.map((i) => String(i.payment.intent.id)).sort() : out;
    };
    expect(await ids(OWNER)).toEqual(["big", "mine", "small"]);
    // Above the ladder the owner goes first; they don't approve what they prepared.
    expect(await ids(APPROVER)).toEqual(["small"]);
    expect(await ids(SMALL)).toEqual(["mine", "small"]);
    expect(await list(DEV)).toEqual({ kind: "forbidden" });
  });

  it("isn't pushed off the list by payments someone else has to answer", async () => {
    const w = world([
      ...Array.from({ length: 150 }, (_, i) => held(`big${i}`, ngn(900_000_000n))),
      held("small", ngn(5_000_000n)),
    ]);
    const out = await listApprovals(w.deps)(member(SMALL));
    expect(out.kind === "listed" && out.items.map((i) => String(i.payment.intent.id))).toEqual([
      "small",
    ]);
  });

  it("marks what needs a fresh sign-in and prices dollar payments from the newest quote", async () => {
    const w = world([
      held("big", ngn(900_000_000n)),
      held("usd", usd(100_000n), { quotedNairaMinor: 160_000_000n }),
      held("unquoted", usd(100_000n)),
    ]);
    const out = await listApprovals(w.deps)(member(OWNER));
    if (out.kind !== "listed") throw new Error(out.kind);
    const byId = new Map(out.items.map((i) => [String(i.payment.intent.id), i]));
    expect(byId.get("big")?.needsFreshSignIn).toBe(true);
    expect(byId.get("usd")?.needsFreshSignIn).toBe(false);
    expect(byId.has("unquoted")).toBe(false);
  });
});

describe("answerPayment", () => {
  const answer = (
    w: ReturnType<typeof world>,
    u: string,
    id: string,
    a: "approve" | "decline",
    s = fresh,
    reason: string | null = null,
  ) => answerPayment(w.deps)(member(u), id, { answer: a, reason }, s);

  it("approves a payment inside the ladder in one step", async () => {
    const w = world([held("p", ngn(5_000_000n))]);
    const out = await answer(w, APPROVER, "p", "approve");
    expect(out.kind).toBe("approved");
    expect(w.state().get("p")?.answers).toMatchObject([{ userId: APPROVER, step: 1 }]);
  });

  it("takes the owner and then a second person above the ladder", async () => {
    const w = world([held("p", ngn(900_000_000n))]);
    expect(await answer(w, APPROVER, "p", "approve")).toEqual({
      kind: "refused",
      why: "owner_first",
    });
    expect((await answer(w, OWNER, "p", "approve")).kind).toBe("awaiting_second");
    expect(await answer(w, OWNER, "p", "approve")).toEqual({
      kind: "refused",
      why: "already_answered",
    });
    expect(await answer(w, SMALL, "p", "approve")).toEqual({ kind: "refused", why: "above_limit" });
    expect((await answer(w, APPROVER, "p", "approve")).kind).toBe("approved");
    expect(
      w
        .state()
        .get("p")
        ?.answers.map((a) => a.step),
    ).toEqual([1, 2]);
  });

  it("asks for a fresh sign-in above ₦5,000,000, but not to decline", async () => {
    const w = world([held("p", ngn(900_000_000n))]);
    expect(await answer(w, OWNER, "p", "approve", stale)).toEqual({
      kind: "refused",
      why: "fresh_sign_in",
    });
    expect((await answer(w, OWNER, "p", "decline", stale)).kind).toBe("declined");
    expect(w.signedAt).toEqual([stale.issuedAt]);
  });

  it("declines without a reason and tells the agent a person declined", async () => {
    const w = world([held("p", ngn(5_000_000n)), held("q", ngn(5_000_000n))]);
    expect((await answer(w, SMALL, "p", "decline")).kind).toBe("declined");
    expect((await answer(w, SMALL, "q", "decline", fresh, "  Wrong account ")).kind).toBe(
      "declined",
    );
    expect(w.rejected).toEqual([
      { id: "p", reason: DEFAULT_DECLINE_MESSAGE },
      { id: "q", reason: "Wrong account" },
    ]);
    expect(w.state().get("p")?.answers[0]?.reason).toBeNull();
    expect(await answer(w, OWNER, "p", "approve")).toEqual({
      kind: "not_awaiting_approval",
      status: "rejected",
    });
  });

  it("refuses the person who prepared it, and people who can't approve", async () => {
    const w = world([held("p", ngn(5_000_000n), { preparedBy: OWNER })]);
    expect(await answer(w, OWNER, "p", "approve")).toEqual({ kind: "refused", why: "prepared_it" });
    expect(await answer(w, DEV, "p", "approve")).toEqual({
      kind: "refused",
      why: "not_an_approver",
    });
    expect(await answer(w, OWNER, "nope", "approve")).toEqual({ kind: "not_found" });
  });

  it("locks a card payment's price before approving, and stops if it moved", async () => {
    const w = world([held("c", usd(100_000n)), held("d", usd(100_000n))], { currency: "USD" });
    expect((await answer(w, OWNER, "c", "approve")).kind).toBe("approved");
    w.failRelock("rate_moved");
    expect((await answer(w, OWNER, "d", "approve")).kind).toBe("price_changed");
    expect(w.relocks).toEqual(["c", "d"]);
    expect(w.state().get("d")?.answers).toEqual([]);
  });

  it("never locks a price for someone the rules refuse", async () => {
    const big = held("c", usd(1_000_000n), { quotedNairaMinor: 1_600_000_000n });
    const w = world([big, held("mine", usd(100_000n), { preparedBy: OWNER })], {
      currency: "USD",
    });
    expect(await answer(w, SMALL, "c", "approve")).toEqual({ kind: "refused", why: "owner_first" });
    expect(await answer(w, OWNER, "c", "approve", stale)).toEqual({
      kind: "refused",
      why: "fresh_sign_in",
    });
    w.relocks.length = 0;
    expect(await answer(w, DEV, "c", "approve")).toMatchObject({ kind: "refused" });
    expect(w.relocks).toEqual([]);
  });

  it("won't pay from a paused agent or to a payee that was replaced", async () => {
    const payee: Payee = {
      id: PayeeId("p1"),
      workspaceId: WS,
      kind: "bank_account",
      label: "Riders",
      tags: ["riders"],
      bankCode: "058",
      accountNumber: "0123456789",
      verifiedName: "RIDERS LTD",
      status: "active",
      activeFrom: instant(NOW - 1),
      createdAt: instant(NOW - 1),
    };
    const base = held("p", ngn(5_000_000n));
    const toPayee = { ...base, intent: { ...base.intent, payeeId: payee.id } };
    const outcome = async (opts: Parameters<typeof world>[1]) => {
      const w = world([toPayee], opts);
      const out = await answer(w, OWNER, "p", "approve");
      // Refused or not, nothing is half-written.
      expect(w.state().get("p")?.answers).toHaveLength(out.kind === "approved" ? 1 : 0);
      return out.kind;
    };
    expect(await outcome({ payee })).toBe("approved");
    expect(await outcome({ payee, agent: "paused" })).toBe("agent_paused");
    expect(await outcome({ payee: { ...payee, status: "disabled" } })).toBe("payee_unavailable");
    expect(await outcome({ payee: null })).toBe("payee_unavailable");
  });

  it("takes the answer back when the mandate changed since the rules judged it", async () => {
    const w = world([held("p", ngn(5_000_000n))], { mandateId: "m2" });
    expect(await answer(w, OWNER, "p", "approve")).toEqual({ kind: "mandate_changed" });
    expect(w.state().get("p")?.answers).toEqual([]);
    expect(w.state().get("p")?.intent.status).toBe("awaiting_approval");
  });
});
