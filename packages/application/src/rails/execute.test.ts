/* eslint-disable @typescript-eslint/require-await -- scripted fakes: async so a throw inside becomes a rejection, as from a real adapter. */
import {
  PAYOUT_FEE_RESERVE_MINOR,
  instant,
  type Instant,
  type IntentId,
  type ProviderId,
  type WorkspaceId,
} from "@ase/domain";
import { beforeEach, describe, expect, it } from "vitest";
import type { Timer } from "../ports";
import { memoryExecution, type MemIntent, type MemoryExecution } from "../test-support";
import { authoriseCardCharge } from "./authorise-card-charge";
import {
  CONFIRM_GIVE_UP_MS,
  NOT_FOUND_TRUSTED_AFTER_MS,
  PAYOUT_REFUSED,
  SWEEP_DELAYS_MS,
  closeCard,
  confirmPayout,
  executeIntent,
  nextConfirmAt,
  sweepCardAttempt,
  type ExecutionDeps,
} from "./execute";
import type {
  CardResult,
  CreateCardRequest,
  IssuerAdapter,
  PayoutResult,
  TransferAdapter,
} from "./ports";
import { MAX_JOB_ATTEMPTS, runJob, runWorker } from "./worker";

const WS = "11111111-1111-4111-8111-111111111111" as WorkspaceId;
const CARD = "22222222-2222-4222-8222-222222222222" as IntentId;
const PAYOUT = "33333333-3333-4333-8333-333333333333" as IntentId;
const MANDATE = "44444444-4444-4444-8444-444444444444";
const PAYEE = "55555555-5555-4555-8555-555555555555";

const NAIRA_TOPUP = 500_000_00n; // 500,000 NGN in kobo
const CARD_USD = 50_00n; // 50 USD in cents
const CARD_NGN = 80_000_00n; // the locked quote's naira for it
/** N1,600.00 per dollar: 5,000 cents cost N80,000.00. */
const RATE = 160_000_000_000n;
const TRANSFER_NGN = 25_000_00n;

/** What the fake did when asked. "lost" means it acted but the answer never came back. */
type Act = "ok" | "fail" | "lost" | "silent" | "throw" | "hang" | "refuse";

/** A card issuer whose next answers the test scripts, and that keeps its own truth. */
function fakeIssuer(id: string, script: Act[] = []) {
  const byKey = new Map<string, { cardRef: string; last4: string; expiresAt: Instant }>();
  const status = new Map<string, "active" | "frozen" | "closed">();
  let n = 0;
  const issue = (key: string, req: CreateCardRequest) => {
    const existing = byKey.get(key);
    if (existing) return existing;
    const card = { cardRef: `${id}-card-${++n}`, last4: "4242", expiresAt: req.expiresAt };
    byKey.set(key, card);
    status.set(card.cardRef, "active");
    return card;
  };
  const adapter: IssuerAdapter & {
    created: number;
    live(): number;
    findAnswers: Act[];
  } = {
    id: id as ProviderId,
    created: 0,
    findAnswers: [],
    live: () => [...status.values()].filter((s) => s !== "closed").length,
    async createCard(req, key): Promise<CardResult> {
      const act = script.shift() ?? "ok";
      switch (act) {
        case "ok": {
          const before = byKey.size;
          const card = issue(key, req);
          if (byKey.size > before) adapter.created++;
          return { status: "issued", ...card };
        }
        case "fail":
          return { status: "failed", retryable: true, reason: "issuer said no" };
        case "refuse":
          return { status: "failed", retryable: false, reason: "issuer refused" };
        case "lost":
          issue(key, req);
          adapter.created++;
          return { status: "unknown" };
        case "silent":
          return { status: "unknown" };
        case "throw":
          throw new Error("socket hang up");
        case "hang":
          return new Promise<CardResult>(() => undefined);
      }
    },
    async findCard(key): Promise<CardResult> {
      if (adapter.findAnswers.shift() === "silent") return { status: "unknown" };
      const card = byKey.get(key);
      return card
        ? { status: "issued", ...card }
        : { status: "failed", retryable: false, reason: "not found" };
    },
    async freezeCard(ref) {
      if (status.get(ref) === "active") status.set(ref, "frozen");
    },
    async closeCard(ref) {
      status.set(ref, "closed");
    },
    async getHealth() {
      return { headroomMinor: null };
    },
  };
  return adapter;
}

/** A transfer provider with the same shape: scripted answers, its own truth. */
function fakeTransfers(id: string, script: Act[] = []) {
  const sent = new Map<string, string>();
  const adapter: TransferAdapter & { sends: number; queries: Act[]; moved(): number } = {
    id: id as ProviderId,
    sends: 0,
    queries: [],
    moved: () => sent.size,
    async resolveAccount() {
      return { accountName: "ADA OBI" };
    },
    async sendTransfer(req): Promise<PayoutResult> {
      adapter.sends++;
      const act = script.shift() ?? "ok";
      switch (act) {
        case "ok":
          sent.set(req.reference, `${id}-ref-${sent.size + 1}`);
          return { status: "succeeded", providerRef: sent.get(req.reference) ?? null };
        case "fail":
          return { status: "failed", retryable: true, reason: "bank offline" };
        case "refuse":
          return { status: "failed", retryable: false, reason: "account closed" };
        case "lost":
          sent.set(req.reference, `${id}-ref-${sent.size + 1}`);
          return { status: "unknown" };
        case "silent":
          return { status: "unknown" };
        case "throw":
          throw new Error("ECONNRESET");
        case "hang":
          return new Promise<PayoutResult>(() => undefined);
      }
    },
    async getTransfer(reference): Promise<PayoutResult> {
      if (adapter.queries.shift() === "silent") return { status: "unknown" };
      const ref = sent.get(reference);
      return ref
        ? { status: "succeeded", providerRef: ref }
        : { status: "failed", retryable: false, reason: "no such transfer" };
    },
    async getHealth() {
      return { headroomMinor: null };
    },
  };
  return adapter;
}

// The application package has no Node or DOM types; the test runner has both.
declare function setTimeout(fn: () => void, ms: number): number;
declare function clearTimeout(handle: number | undefined): void;

/**
 * Deadlines fire on the next macrotask, so a fake that answers (microtasks)
 * always wins and one that hangs always loses. Short waits never fire.
 */
const deadlineTimer: Timer = {
  after(ms) {
    let handle: number | undefined;
    const elapsed = new Promise<void>((resolve) => {
      if (ms >= 2_000) handle = setTimeout(resolve, 0);
    });
    return { elapsed, cancel: () => clearTimeout(handle) };
  },
};

let t: number;
let mem: MemoryExecution;
const clock = { now: (): Instant => instant(t) };

function deps(issuers: IssuerAdapter[], transfers: TransferAdapter[] = []): ExecutionDeps {
  return {
    store: mem.store,
    health: mem.health,
    rails: { issuers, transfers, billers: [] },
    clock,
    timer: deadlineTimer,
  };
}

const cardIntent = (over: Partial<MemIntent> = {}): Omit<MemIntent, "status"> => ({
  id: CARD,
  workspaceId: WS,
  mandateId: MANDATE,
  rail: "card",
  amountMinor: CARD_USD,
  currency: "USD",
  merchant: "openai.com",
  payeeId: null,
  task: "API credits",
  quote: { sellMinor: CARD_NGN, buyMinor: CARD_USD, rateMicro: RATE },
  ...over,
});

const transferIntent = (): Omit<MemIntent, "status"> => ({
  id: PAYOUT,
  workspaceId: WS,
  mandateId: MANDATE,
  rail: "transfer",
  amountMinor: TRANSFER_NGN,
  currency: "NGN",
  merchant: null,
  payeeId: PAYEE,
  task: "Pay the plumber",
  quote: null,
});

const status = (id: string) => mem.state.intents.find((i) => i.id === id)?.status;
const failure = (id: string) => mem.state.failures.find((f) => f.intentId === id)?.code;
const activeCards = () => mem.state.cards.filter((c) => c.status === "active");
const wallet = () => mem.balance(WS, "wallet", "NGN");
const hold = () => mem.balance(WS, "hold", "NGN");
const jobs = (kind: string) => mem.state.jobs.filter((j) => j.kind === kind);

function ledgerBalances(): void {
  for (const currency of ["NGN", "USD"] as const) {
    const total = mem.state.entries
      .filter((e) => e.currency === currency)
      .reduce((s, e) => s + e.minor, 0n);
    expect(total, `${currency} ledger sums to zero`).toBe(0n);
  }
}

beforeEach(() => {
  t = 1_800_000_000_000;
  mem = memoryExecution();
  mem.topUp(WS, NAIRA_TOPUP);
  mem.state.payees.push({
    id: PAYEE,
    workspaceId: WS,
    target: {
      kind: "bank_account",
      bankCode: "058",
      accountNumber: "0123456789",
      accountName: "ADA OBI",
    },
  });
});

describe("executeIntent, cards", () => {
  it("funds from the locked quote and issues one card", async () => {
    const issuer = fakeIssuer("alpha");
    mem.approve(cardIntent(), clock.now());
    await executeIntent(deps([issuer]), WS, CARD);

    expect(status(CARD)).toBe("card_issued");
    expect(activeCards()).toHaveLength(1);
    expect(activeCards()[0]).toMatchObject({ merchant: "openai.com", limitMinor: CARD_USD });
    expect(wallet()).toBe(NAIRA_TOPUP - CARD_NGN);
    expect(hold()).toBe(0n);
    expect(mem.balance(WS, "issuer_float", "USD")).toBe(CARD_USD);
    ledgerBalances();
  });

  it("running the job again changes nothing", async () => {
    const issuer = fakeIssuer("alpha");
    mem.approve(cardIntent(), clock.now());
    await executeIntent(deps([issuer]), WS, CARD);
    await executeIntent(deps([issuer]), WS, CARD);
    expect(issuer.created).toBe(1);
    expect(mem.state.cards).toHaveLength(1);
    expect(wallet()).toBe(NAIRA_TOPUP - CARD_NGN);
  });

  it("fails without touching the wallet when it holds too little", async () => {
    const issuer = fakeIssuer("alpha");
    mem.approve(
      cardIntent({ quote: { sellMinor: NAIRA_TOPUP + 1n, buyMinor: CARD_USD, rateMicro: RATE } }),
      0 as Instant,
    );
    await executeIntent(deps([issuer]), WS, CARD);
    expect(status(CARD)).toBe("failed");
    expect(failure(CARD)).toBe("insufficient_funds");
    expect(issuer.created).toBe(0);
    expect(mem.state.attempts).toHaveLength(0);
    expect(wallet()).toBe(NAIRA_TOPUP);
  });

  it("fails when no FX quote is locked", async () => {
    mem.approve(cardIntent({ quote: null }), clock.now());
    await executeIntent(deps([fakeIssuer("alpha")]), WS, CARD);
    expect(status(CARD)).toBe("failed");
    expect(failure(CARD)).toBe("fx_not_locked");
    expect(wallet()).toBe(NAIRA_TOPUP);
  });

  it("fails over after a certain failure, a throw and a hang", async () => {
    const a = fakeIssuer("alpha", ["fail"]);
    const b = fakeIssuer("bravo", ["throw"]);
    const c = fakeIssuer("charlie", ["hang"]);
    const d = fakeIssuer("delta");
    mem.approve(cardIntent(), clock.now());
    await executeIntent(deps([a, b, c, d]), WS, CARD);
    expect(status(CARD)).toBe("card_issued");
    expect(activeCards()).toEqual([expect.objectContaining({ issuerId: "delta" })]);
    expect(mem.state.attempts.map((x) => x.status)).toEqual([
      "failed",
      "unknown",
      "unknown",
      "succeeded",
    ]);
  });

  it("releases the hold when every issuer fails", async () => {
    mem.approve(cardIntent(), clock.now());
    await executeIntent(
      deps([fakeIssuer("alpha", ["fail"]), fakeIssuer("bravo", ["fail"])]),
      WS,
      CARD,
    );
    expect(status(CARD)).toBe("failed");
    expect(failure(CARD)).toBe("no_issuer_available");
    expect(wallet()).toBe(NAIRA_TOPUP);
    expect(hold()).toBe(0n);
    ledgerBalances();
  });

  it("adopts a card that was created but whose answer was lost", async () => {
    const issuer = fakeIssuer("alpha", ["lost"]);
    mem.approve(cardIntent(), clock.now());
    await executeIntent(deps([issuer]), WS, CARD);
    expect(status(CARD)).toBe("card_issued");
    expect(issuer.created).toBe(1);
    expect(mem.state.attempts.map((x) => x.status)).toEqual(["succeeded"]);
  });

  it("closes a late card found by the sweep after another issuer won", async () => {
    const a = fakeIssuer("alpha", ["lost"]);
    a.findAnswers.push("silent"); // the immediate "did that work?" gets no answer
    const b = fakeIssuer("bravo");
    mem.approve(cardIntent(), clock.now());
    const d = deps([a, b]);
    await executeIntent(d, WS, CARD);
    expect(activeCards()).toEqual([expect.objectContaining({ issuerId: "bravo" })]);
    expect(a.live()).toBe(1); // a stray card is open at alpha

    const sweep = jobs("sweep_card_attempt")[0];
    expect(sweep?.runAfter).toBe(t + (SWEEP_DELAYS_MS[0] ?? 0));
    t += SWEEP_DELAYS_MS[0] ?? 0;
    await sweepCardAttempt(d, WS, sweep?.payload ?? {});
    const close = jobs("close_card")[0];
    expect(close).toBeDefined();
    await closeCard(d, WS, close?.payload ?? {});

    expect(a.live()).toBe(0);
    expect(b.live()).toBe(1);
    expect(activeCards()).toHaveLength(1);
    expect(mem.state.cards.find((c) => c.issuerId === "alpha")?.status).toBe("closed");
    expect(mem.state.attempts.map((x) => x.status)).toEqual(["failed", "succeeded"]);
  });

  it("closes a card that turns up after the intent already failed", async () => {
    const a = fakeIssuer("alpha", ["lost"]);
    a.findAnswers.push("silent");
    mem.approve(cardIntent(), clock.now());
    const d = deps([a]);
    await executeIntent(d, WS, CARD);
    expect(status(CARD)).toBe("failed");
    expect(wallet()).toBe(NAIRA_TOPUP);

    t += SWEEP_DELAYS_MS[0] ?? 0;
    await sweepCardAttempt(d, WS, jobs("sweep_card_attempt")[0]?.payload ?? {});
    await closeCard(d, WS, jobs("close_card")[0]?.payload ?? {});
    expect(a.live()).toBe(0);
    expect(activeCards()).toHaveLength(0);
    expect(wallet()).toBe(NAIRA_TOPUP);
    ledgerBalances();
  });

  it("two workers on the same intent leave exactly one live card", async () => {
    const issuer = fakeIssuer("alpha");
    const other = fakeIssuer("bravo");
    mem.approve(cardIntent(), clock.now());
    const d = deps([issuer, other]);
    await Promise.all([executeIntent(d, WS, CARD), executeIntent(d, WS, CARD)]);
    for (const j of jobs("close_card")) await closeCard(d, WS, j.payload);
    expect(issuer.live() + other.live()).toBe(1);
    expect(activeCards()).toHaveLength(1);
    expect(wallet()).toBe(NAIRA_TOPUP - CARD_NGN);
    ledgerBalances();
  });
});

describe("executeIntent, transfers", () => {
  it("sends once and settles", async () => {
    const p = fakeTransfers("apay");
    mem.approve(transferIntent(), clock.now());
    await executeIntent(deps([], [p]), WS, PAYOUT);
    expect(status(PAYOUT)).toBe("settled");
    expect(p.sends).toBe(1);
    expect(wallet()).toBe(NAIRA_TOPUP - TRANSFER_NGN);
    expect(hold()).toBe(0n);
    ledgerBalances();
  });

  it("asks by reference after a lost answer and never sends again", async () => {
    const p = fakeTransfers("apay", ["lost"]);
    const q = fakeTransfers("bpay");
    mem.approve(transferIntent(), clock.now());
    await executeIntent(deps([], [p, q]), WS, PAYOUT);
    expect(status(PAYOUT)).toBe("settled");
    expect(p.sends + q.sends).toBe(1);
    expect(p.moved() + q.moved()).toBe(1);
  });

  it("fails over only after a certain failure", async () => {
    const p = fakeTransfers("apay", ["fail"]);
    const q = fakeTransfers("bpay");
    mem.approve(transferIntent(), clock.now());
    await executeIntent(deps([], [p, q]), WS, PAYOUT);
    expect(status(PAYOUT)).toBe("settled");
    expect(q.moved()).toBe(1);
    expect(mem.state.attempts.map((a) => a.status)).toEqual(["failed", "succeeded"]);
  });

  it("a refusal is the same at every provider: it fails at once, marked refused", async () => {
    const p = fakeTransfers("apay", ["refuse"]);
    const q = fakeTransfers("bpay");
    mem.approve(transferIntent(), clock.now());
    await executeIntent(deps([], [p, q]), WS, PAYOUT);
    expect(status(PAYOUT)).toBe("failed");
    expect(failure(PAYOUT)).toBe(PAYOUT_REFUSED);
    expect(q.sends).toBe(0);
    expect(wallet()).toBe(NAIRA_TOPUP);
    expect(hold()).toBe(0n);
    ledgerBalances();
  });

  it("an unanswered transfer waits, then goes to a person after 30 minutes, holding the money", async () => {
    const p = fakeTransfers("apay", ["hang"]);
    const q = fakeTransfers("bpay");
    mem.approve(transferIntent(), clock.now());
    const d = deps([], [p, q]);
    p.queries.push("silent");
    await executeIntent(d, WS, PAYOUT);
    expect(status(PAYOUT)).toBe("confirming");
    expect(jobs("confirm_payout")[0]?.runAfter).toBe(t + 10_000);

    for (let i = 0; i < 20; i++) p.queries.push("silent");
    t += 5 * 60_000;
    await confirmPayout(d, WS, PAYOUT);
    expect(status(PAYOUT)).toBe("confirming");

    t += CONFIRM_GIVE_UP_MS;
    await confirmPayout(d, WS, PAYOUT);
    expect(status(PAYOUT)).toBe("needs_attention");
    expect(failure(PAYOUT)).toBe("unconfirmed_after_thirty_minutes");
    expect(p.sends + q.sends).toBe(1);
    expect(hold()).toBe(TRANSFER_NGN + PAYOUT_FEE_RESERVE_MINOR); // never released on a guess
  });

  it("does not believe an early 'not found'; once it does, the payment fails and is never re-sent", async () => {
    const p = fakeTransfers("apay", ["hang"]); // nothing moved, no answer
    const q = fakeTransfers("bpay");
    mem.approve(transferIntent(), clock.now());
    const d = deps([], [p, q]);
    await executeIntent(d, WS, PAYOUT);
    // Asked at once, apay says "no such transfer"; too early to trust.
    expect(status(PAYOUT)).toBe("confirming");
    expect(q.sends).toBe(0);

    t += NOT_FOUND_TRUSTED_AFTER_MS;
    await confirmPayout(d, WS, PAYOUT);
    expect(status(PAYOUT)).toBe("failed");
    expect(failure(PAYOUT)).toBe("provider_failed");
    expect(p.sends + q.sends).toBe(1);
    expect(p.moved() + q.moved()).toBe(0);
    expect(wallet()).toBe(NAIRA_TOPUP);
    expect(hold()).toBe(0n);
    ledgerBalances();
  });

  it("fails and releases the hold when the payee is gone", async () => {
    mem.state.payees.length = 0;
    mem.approve(transferIntent(), clock.now());
    await executeIntent(deps([], [fakeTransfers("apay")]), WS, PAYOUT);
    expect(status(PAYOUT)).toBe("failed");
    expect(failure(PAYOUT)).toBe("payee_missing");
    expect(wallet()).toBe(NAIRA_TOPUP);
  });
});

describe("nextConfirmAt", () => {
  const at = (elapsed: number) => nextConfirmAt(0 as Instant, elapsed as Instant);
  it("follows 10 s, 30 s, 2 min, 10 min, then every 10 min, until 30 min", () => {
    expect(at(0)).toBe(10_000);
    expect(at(10_000)).toBe(40_000);
    expect(at(40_000)).toBe(160_000);
    expect(at(160_000)).toBe(760_000);
    expect(at(760_000)).toBe(1_360_000);
    expect(at(1_360_000)).toBe(1_800_000);
    expect(at(1_800_000)).toBeNull();
  });
});

describe("breaker", () => {
  it("after five failures in a minute the issuer is skipped", async () => {
    const flaky = fakeIssuer("alpha", ["fail", "fail", "fail", "fail", "fail"]);
    const steady = fakeIssuer("bravo");
    for (let i = 0; i < 6; i++) {
      const id = `22222222-2222-4222-8222-00000000000${i}` as IntentId;
      mem.approve(cardIntent({ id }), clock.now());
      await executeIntent(deps([flaky, steady]), WS, id);
      t += 1_000;
    }
    const tried = mem.state.attempts.filter((a) => a.providerId === "alpha").length;
    expect(tried).toBeLessThanOrEqual(5);
    expect(mem.state.intents.every((i) => i.status === "card_issued")).toBe(true);
  });
});

describe("authoriseCardCharge", () => {
  it("approves one charge at the card's merchant, then freezes the card", async () => {
    const issuer = fakeIssuer("alpha");
    mem.approve(cardIntent(), clock.now());
    await executeIntent(deps([issuer]), WS, CARD);
    const card = activeCards()[0];
    const authorise = authoriseCardCharge({ store: mem.store, clock });
    const meta = { workspaceId: WS, intentId: CARD };
    const charge = { merchant: "openai.com", amountMinor: 49_99n, currency: "USD" as const };

    const first = await authorise(meta, "alpha" as ProviderId, card?.cardRef ?? "", charge);
    expect(first.outcome).toBe("approve");
    expect(jobs("freeze_card")).toHaveLength(1);
    const second = await authorise(meta, "alpha" as ProviderId, card?.cardRef ?? "", charge);
    expect(second.outcome).toBe("decline");
    const elsewhere = await authorise(meta, "alpha" as ProviderId, card?.cardRef ?? "", {
      ...charge,
      merchant: "evil.example",
    });
    expect(elsewhere.outcome).toBe("decline");
    expect(mem.state.authorisations).toHaveLength(3);
  });

  it("declines a card it never issued, without recording it", async () => {
    const authorise = authoriseCardCharge({ store: mem.store, clock });
    const answer = await authorise(
      { workspaceId: WS, intentId: CARD },
      "alpha" as ProviderId,
      "nope",
      {
        merchant: "openai.com",
        amountMinor: 1n,
        currency: "USD",
      },
    );
    expect(answer).toEqual({ outcome: "decline", reason: "card_not_active" });
    expect(mem.state.authorisations).toHaveLength(0);
  });
});

describe("worker", () => {
  it("claims the execute job the approval wrote and finishes it", async () => {
    mem.approve(cardIntent(), clock.now());
    const reports = await runWorker(deps([fakeIssuer("alpha")]));
    expect(reports).toEqual([{ kind: "done" }]);
    expect(status(CARD)).toBe("card_issued");
    expect(jobs("execute_intent")[0]?.status).toBe("done");
  });

  it("a job with a bad payload dies at once", async () => {
    const job = { id: "x", workspaceId: WS, kind: "execute_intent", payload: {}, attempts: 1 };
    expect((await runJob(deps([]), job)).kind).toBe("dead");
  });

  it("an unknown kind dies at once", async () => {
    const job = { id: "x", workspaceId: WS, kind: "webhook", payload: {}, attempts: 1 };
    expect((await runJob(deps([]), job)).kind).toBe("dead");
  });

  it("closing a card is retried, never given up", async () => {
    const issuer = fakeIssuer("alpha");
    issuer.closeCard = () => Promise.reject(new Error("issuer down"));
    const job = {
      id: "x",
      workspaceId: WS,
      kind: "close_card",
      payload: { issuer_id: "alpha", card_ref: "alpha-card-1", intent_id: CARD },
      attempts: MAX_JOB_ATTEMPTS + 5,
    };
    expect((await runJob(deps([issuer]), job)).kind).toBe("retry");
  });

  it("after the last try, a payout still in doubt goes to a person, not back to the wallet", async () => {
    mem.approve(transferIntent(), clock.now());
    const p = fakeTransfers("apay", ["lost"]);
    p.queries.push("silent");
    const d = deps([], [p]);
    await executeIntent(d, WS, PAYOUT);
    expect(status(PAYOUT)).toBe("confirming");
    // The first store call fails, so the job throws; giving up then works.
    let calls = 0;
    const flaky: ExecutionDeps = {
      ...d,
      store: {
        ...d.store,
        inWorkspace: (ws, fn) =>
          ++calls === 1 ? Promise.reject(new Error("db down")) : d.store.inWorkspace(ws, fn),
      },
    };
    const job = {
      id: "y",
      workspaceId: WS,
      kind: "confirm_payout",
      payload: { intent_id: PAYOUT },
      attempts: MAX_JOB_ATTEMPTS,
    };
    expect((await runJob(flaky, job)).kind).toBe("dead");
    expect(status(PAYOUT)).toBe("needs_attention");
    expect(failure(PAYOUT)).toBe("job_dead");
    expect(hold()).toBe(TRANSFER_NGN + PAYOUT_FEE_RESERVE_MINOR);
  });

  it("is not marked dead when it cannot even give up", async () => {
    mem.approve(cardIntent(), clock.now());
    const d = deps([fakeIssuer("alpha")]);
    const down: ExecutionDeps = {
      ...d,
      store: {
        ...d.store,
        inWorkspace: () => Promise.reject(new Error("db down")),
      },
    };
    const job = {
      id: "z",
      workspaceId: WS,
      kind: "execute_intent",
      payload: { intent_id: CARD },
      attempts: MAX_JOB_ATTEMPTS,
    };
    const report = await runJob(down, job);
    expect(report.kind).toBe("retry");
    expect(status(CARD)).toBe("approved");
  });
});
