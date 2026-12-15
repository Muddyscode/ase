/**
 * ADR 0015: the Claude meter and daily limit through submitSpendIntent, and
 * the account, admin and key use cases over in-memory ports.
 */
import {
  AgentId,
  MandateId,
  Money,
  WorkspaceId,
  createMandate,
  instant,
  type Instant,
} from "@ase/domain";
import { beforeEach, describe, expect, it } from "vitest";
import {
  submitSpendIntent,
  utcDayStart,
  utcMonthStart,
  type SubmitCommand,
} from "../intents/submit-spend-intent";
import type { MemberDirectory } from "../member/ports";
import type { ClaudeMeter, ClaudeUsage } from "../ports";
import {
  fakeChecker,
  fakeFx,
  fakeHasher,
  manualTimer,
  memoryStore,
  memoryWorld,
  type MemoryWorld,
} from "../test-support/memory-store";
import {
  ASK_AGAIN_AFTER_MS,
  adminConsole,
  agentKeys,
  dailyLimitFrom,
  getAccount,
  requestAccess,
  sandboxAccess,
} from "./platform";
import {
  RequestNotWaitingError,
  type AccessRequestRow,
  type AccountStore,
  type AdminStore,
  type SandboxState,
} from "./ports";

const NOW = instant(Date.UTC(2026, 11, 15, 11, 0));
const WS = WorkspaceId("ws_sandbox");
const AGENT = AgentId("agent_s");
const clock = { now: () => NOW };

describe("UTC windows (B2)", () => {
  it("starts the day and month at midnight UTC", () => {
    expect(utcDayStart(NOW)).toBe(Date.UTC(2026, 11, 15));
    expect(utcMonthStart(NOW)).toBe(Date.UTC(2026, 11, 1));
  });
});

describe("submitSpendIntent with a meter and a daily limit", () => {
  let world: MemoryWorld;
  let checker: ReturnType<typeof fakeChecker>;
  let allowed: boolean;
  let recorded: { usage: ClaudeUsage; ok: boolean }[];
  let state: SandboxState;
  let n = 0;

  const meter: ClaudeMeter = {
    allowed: () => Promise.resolve(allowed),
    record: (_ws, usage, ok) => {
      recorded.push({ usage, ok });
      return Promise.resolve();
    },
  };

  const card = (over: Partial<SubmitCommand> = {}): SubmitCommand => ({
    agent: { agentId: AGENT, workspaceId: WS },
    idempotencyKey: `key-${++n}`,
    requestHash: "a".repeat(64),
    rail: "card",
    amountMinor: 2_000n,
    currency: "USD",
    merchant: "vercel.com",
    payeeId: null,
    task: "Pay for hosting",
    reason: "Hosting renewal",
    ...over,
  });

  const submit = () =>
    submitSpendIntent({
      store: memoryStore(world),
      clock,
      checker,
      hasher: fakeHasher,
      timer: manualTimer(),
      fx: fakeFx(() => NOW),
      meter,
      dailyLimit: dailyLimitFrom({ state: () => Promise.resolve(state) }),
    });

  beforeEach(() => {
    world = memoryWorld();
    world.agents.set(AGENT, { id: AGENT, status: "active", workspaceId: WS });
    world.mandates.push(
      createMandate({
        id: MandateId("m"),
        workspaceId: WS,
        agentId: AGENT,
        version: 1,
        purpose: "A bookkeeping agent",
        currency: "USD",
        period: "month",
        periodBudget: Money.of(50_000n, "USD"),
        singlePaymentCap: Money.of(50_000n, "USD"),
        approvalThreshold: Money.of(10_000n, "USD"),
        payees: { card: { mode: "deny", merchants: [] } },
        maxRequestsPerHour: 30,
        timeWindow: null,
        activeFrom: instant(Date.UTC(2026, 10, 1)),
        revokedAt: null,
      }),
    );
    checker = fakeChecker();
    allowed = true;
    recorded = [];
    state = { kind: "sandbox", status: "active", dailyLimit: 50, intentsToday: 0 };
  });

  it("asks Claude and records the tokens", async () => {
    const r = await submit()(card());
    expect(r.kind).toBe("created");
    expect(checker.calls).toBe(1);
    expect(recorded).toEqual([
      { usage: { model: "fake-model", inputTokens: 400, outputTokens: 60 }, ok: true },
    ]);
  });

  it("holds the intent for a person, without asking Claude, when checks are paused", async () => {
    allowed = false;
    const r = await submit()(card());
    if (r.kind !== "created") throw new Error(r.kind);
    expect(checker.calls).toBe(0);
    expect(r.intent.status).toBe("awaiting_approval");
    const match = r.intent.decision?.checks.find((c) => c.rule === "intent_match");
    expect(match?.code).toBe("intent_paused");
  });

  it("refuses a new intent past the daily limit, and still answers a replay", async () => {
    const first = card();
    expect((await submit()(first)).kind).toBe("created");
    state = { ...state, intentsToday: 50 };
    expect(await submit()(card())).toEqual({ kind: "daily_limit", limit: 50 });
    expect((await submit()(first)).kind).toBe("replayed");
  });

  it("never limits a live workspace", async () => {
    state = { kind: "live", status: null, dailyLimit: null, intentsToday: 9999 };
    expect((await submit()(card())).kind).toBe("created");
  });
});

describe("sandboxAccess", () => {
  it.each([
    [{ kind: "live", status: null, dailyLimit: null, intentsToday: 0 }, "ok"],
    [{ kind: "sandbox", status: "active", dailyLimit: 50, intentsToday: 0 }, "ok"],
    [{ kind: "sandbox", status: "paused", dailyLimit: 50, intentsToday: 0 }, "paused"],
    [{ kind: "sandbox", status: "removed", dailyLimit: 50, intentsToday: 0 }, "removed"],
  ] as const)("%o is %s", async (s, expected) => {
    const gate = sandboxAccess({ sandboxes: { state: () => Promise.resolve(s) }, clock });
    expect(await gate(WS)).toBe(expected);
  });
});

// --- Accounts ---------------------------------------------------------------

const ME = { userId: "00000000-0000-4000-8000-000000000001", email: "ada@example.com" };
const OP = "00000000-0000-4000-8000-0000000000ff";

function accounts(latest: AccessRequestRow | null = null) {
  const seen: string[] = [];
  const inserted: unknown[] = [];
  const store: AccountStore & {
    seen: string[];
    inserted: unknown[];
    latest: AccessRequestRow | null;
  } = {
    seen,
    inserted,
    latest,
    seePerson: (i) => {
      seen.push(i.userId);
      return Promise.resolve();
    },
    isOperator: (id) => Promise.resolve(id === OP),
    latestRequest: () => Promise.resolve(store.latest),
    insertRequest: (_i, r) => {
      inserted.push(r);
      store.latest = {
        id: "r1",
        status: "pending",
        createdAt: NOW,
        decidedAt: null,
        workspaceId: null,
      };
      return Promise.resolve(store.latest);
    },
  };
  return store;
}

const noWorkspace: MemberDirectory = { workspacesOf: () => Promise.resolve([]) };
const rejectedAt = (at: Instant): AccessRequestRow => ({
  id: "r0",
  status: "rejected",
  createdAt: at,
  decidedAt: at,
  workspaceId: null,
});
const input = { name: "  Ada   Obi ", building: "A bookkeeping agent", company: "" };

describe("getAccount and requestAccess", () => {
  it("records the sign-in and reports the person", async () => {
    const store = accounts();
    const a = await getAccount({ accounts: store, directory: noWorkspace, clock })(ME);
    expect(store.seen).toEqual([ME.userId]);
    expect(a).toMatchObject({ operator: false, membership: null, request: null, askAgainAt: null });
  });

  it("creates a request with clean text", async () => {
    const store = accounts();
    const r = await requestAccess({ accounts: store, directory: noWorkspace, clock })(ME, input);
    expect(r.kind).toBe("created");
    expect(store.inserted).toEqual([
      { name: "Ada Obi", building: "A bookkeeping agent", company: null },
    ]);
  });

  it.each([
    [{ ...input, name: " " }, "name"],
    [{ ...input, building: "x".repeat(501) }, "building"],
    [{ ...input, company: "a\u0000b" }, "company"],
  ] as const)("refuses %o as %s", async (bad, field) => {
    const r = await requestAccess({ accounts: accounts(), directory: noWorkspace, clock })(ME, bad);
    expect(r).toEqual({ kind: "invalid", field });
  });

  it("answers waiting, member, and too soon", async () => {
    const waiting = accounts({
      id: "r",
      status: "pending",
      createdAt: NOW,
      decidedAt: null,
      workspaceId: null,
    });
    expect(
      (await requestAccess({ accounts: waiting, directory: noWorkspace, clock })(ME, input)).kind,
    ).toBe("waiting");
    const member: MemberDirectory = {
      workspacesOf: () => Promise.resolve([{ workspaceId: WS, role: "owner" }]),
    };
    expect(
      (await requestAccess({ accounts: accounts(), directory: member, clock })(ME, input)).kind,
    ).toBe("member");
    const recent = accounts(rejectedAt(instant(NOW - 86_400_000)));
    expect(
      await requestAccess({ accounts: recent, directory: noWorkspace, clock })(ME, input),
    ).toEqual({
      kind: "too_soon",
      askAgainAt: NOW - 86_400_000 + ASK_AGAIN_AFTER_MS,
    });
    const old = accounts(rejectedAt(instant(NOW - ASK_AGAIN_AFTER_MS - 1)));
    expect(
      (await requestAccess({ accounts: old, directory: noWorkspace, clock })(ME, input)).kind,
    ).toBe("created");
  });
});

// --- Admin ------------------------------------------------------------------

function adminStore(over: Partial<AdminStore> = {}): AdminStore & { calls: string[] } {
  const calls: string[] = [];
  const store: AdminStore & { calls: string[] } = {
    calls,
    overview: () => {
      calls.push("overview");
      return Promise.reject(new Error("not stubbed"));
    },
    requests: () => Promise.resolve([]),
    sandboxes: () => Promise.resolve([]),
    approve: (_op, _id, key) => {
      calls.push(`approve:${key.prefix}`);
      return Promise.resolve({ workspaceId: WS, created: true });
    },
    reject: () => Promise.resolve(true),
    updateSandbox: (_op, _ws, action, limit) => {
      calls.push(`${action}:${String(limit)}`);
      return Promise.resolve(true);
    },
    updateSettings: (_op, limit, enabled) =>
      Promise.resolve({ limitMicroUsd: limit ?? 10_000_000, checksEnabled: enabled ?? true }),
    ...over,
  };
  return store;
}

const minter = {
  mint: () => ({ key: "ase_sk_x", prefix: "ase_abcdefghijkl", hash: "h".repeat(64) }),
};
const ID = "00000000-0000-4000-8000-00000000abcd";

describe("adminConsole", () => {
  it("refuses a person who is not an operator before any admin query", async () => {
    const admin = adminStore();
    const console_ = adminConsole({ accounts: accounts(), admin, minter, clock });
    expect(await console_.overview(ME.userId)).toEqual({ ok: false, reason: "not_operator" });
    expect(admin.calls).toEqual([]);
  });

  it("approves with a minted key nobody sees", async () => {
    const admin = adminStore();
    const r = await adminConsole({ accounts: accounts(), admin, minter, clock }).approve(OP, ID);
    expect(r).toEqual({ ok: true, value: { workspaceId: WS, created: true } });
    expect(admin.calls).toEqual(["approve:ase_abcdefghijkl"]);
  });

  it("answers conflict when the request is no longer waiting", async () => {
    const admin = adminStore({
      approve: () => Promise.reject(new RequestNotWaitingError("request is rejected")),
    });
    const r = await adminConsole({ accounts: accounts(), admin, minter, clock }).approve(OP, ID);
    expect(r).toEqual({ ok: false, reason: "conflict", message: "request is rejected" });
  });

  it("checks the daily limit and the Claude limit", async () => {
    const admin = adminStore();
    const c = adminConsole({ accounts: accounts(), admin, minter, clock });
    expect((await c.sandbox(OP, ID, "limit", 0)).ok).toBe(false);
    expect((await c.sandbox(OP, ID, "limit", 501)).ok).toBe(false);
    expect(await c.sandbox(OP, ID, "limit", 120)).toEqual({ ok: true, value: true });
    expect(await c.sandbox(OP, ID, "pause", 7)).toEqual({ ok: true, value: true });
    expect(admin.calls).toEqual(["limit:120", "pause:null"]);
    expect((await c.settings(OP, { limitMicroUsd: -1, checksEnabled: null })).ok).toBe(false);
    expect(await c.settings(OP, { limitMicroUsd: 10_000_000, checksEnabled: false })).toEqual({
      ok: true,
      value: { limitMicroUsd: 10_000_000, checksEnabled: false },
    });
  });

  it("refuses an over-long rejection note", async () => {
    const c = adminConsole({ accounts: accounts(), admin: adminStore(), minter, clock });
    expect((await c.reject(OP, ID, "x".repeat(501))).ok).toBe(false);
    expect(await c.reject(OP, ID, "  ")).toEqual({ ok: true, value: true });
  });
});

describe("agentKeys", () => {
  it("lets only an owner make a key, and shows it once", async () => {
    const keys = agentKeys({
      minter,
      keys: {
        agents: () => Promise.resolve([]),
        replaceKey: (user) => Promise.resolve(user === ME.userId ? { keyCreatedAt: NOW } : null),
      },
    });
    expect(await keys.rotate({ userId: ME.userId, role: "approver" }, ID)).toEqual({
      kind: "forbidden",
    });
    expect(await keys.rotate({ userId: "someone", role: "owner" }, ID)).toEqual({
      kind: "not_found",
    });
    expect(await keys.rotate({ userId: ME.userId, role: "owner" }, ID)).toEqual({
      kind: "created",
      key: "ase_sk_x",
      prefix: "ase_abcdefghijkl",
      createdAt: NOW,
    });
  });
});
