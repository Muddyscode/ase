import { instant } from "@ase/domain";
import { describe, expect, it } from "vitest";
import type { Identity } from "../platform/ports";
import {
  consoleKeyRequests,
  consoleOverview,
  consolePaymentCounts,
  consolePayments,
  decideConsoleKeyRequest,
  openConsole,
  openConsolePayment,
  startConsoleSession,
} from "./console";
import type { ConsoleKeyRequest, ConsoleStore, ConsoleWrite } from "./ports";

const DAY = 24 * 60 * 60 * 1000;
const OP = "00000000-0000-4000-8000-0000000000aa";
const SESSION = "00000000-0000-4000-8000-0000000000bb";
const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const who = (aal: "aal1" | "aal2" | null): Identity => ({ userId: OP, email: null, aal });

function store(extra: Partial<ConsoleStore> = {}) {
  const requests: ConsoleKeyRequest[] = [1, 2, 3].map((n) => ({
    id: id(n),
    source: "public_page",
    workspaceId: null,
    email: "ada@example.com",
    name: "Ada",
    company: null,
    purpose: "Try it",
    environment: "sandbox",
    scopes: ["payments:create"],
    status: "pending",
    createdAt: instant(n * 1000),
    decidedAt: null,
    decisionNote: null,
    keyId: null,
    framework: "Claude Agent SDK",
    monthlyPayments: "under_100",
    callbackUrl: null,
  }));
  const decisions: unknown[] = [];
  const s: ConsoleStore = {
    startSession: (op) =>
      Promise.resolve(op === OP ? { id: SESSION, startedAt: instant(1_000) } : null),
    touchSession: (session, op) => Promise.resolve(session === SESSION && op === OP),
    endSession: () => Promise.resolve(true),
    overview: (_op, dayStart) =>
      Promise.resolve({
        workspaces: 2,
        paymentsToday: dayStart,
        waitingKeyRequests: 1,
        claudeMicroUsdToday: 0n,
      }),
    workspaces: () => Promise.resolve([]),
    setAudience: () => Promise.resolve({ kind: "done" }),
    keyRequests: (_op, _status, before, limit) =>
      Promise.resolve(
        [...requests]
          .reverse()
          .filter((r) => before === null || r.createdAt < before.at)
          .slice(0, limit),
      ),
    keyRequest: (_op, requestId) =>
      Promise.resolve(requests.find((r) => r.id === requestId) ?? null),
    decideKeyRequest: (...args) => {
      decisions.push(args);
      return Promise.resolve<ConsoleWrite>({ kind: "done" });
    },
    plans: () => Promise.resolve([]),
    setPlan: () => Promise.resolve({ kind: "done" }),
    apiRequests: () => Promise.resolve([]),
    actions: () => Promise.resolve([]),
    paymentCounts: () => Promise.resolve([]),
    payments: () => Promise.resolve([]),
    openPayment: () => Promise.resolve({ kind: "not_found" }),
    ...extra,
  };
  return { s, decisions };
}

describe("console sessions (rules 45 and 46)", () => {
  it("starts only with the authenticator code too, for operators", async () => {
    const { s } = store();
    expect(await startConsoleSession(s)(who("aal1"))).toEqual({ kind: "needs_aal2" });
    expect(await startConsoleSession(s)({ ...who("aal2"), userId: id(9) })).toEqual({
      kind: "forbidden",
    });
    expect(await startConsoleSession(s)(who("aal2"))).toEqual({
      kind: "started",
      sessionId: SESSION,
      expiresAt: 1_000 + 8 * 60 * 60 * 1000,
    });
  });

  it("opens each request only on a live session of one's own", async () => {
    const { s } = store();
    const open = openConsole(s);
    expect(await open(who("aal1"), SESSION)).toEqual({ kind: "needs_aal2" });
    expect(await open(who("aal2"), undefined)).toEqual({ kind: "signed_out" });
    expect(await open(who("aal2"), "nope")).toEqual({ kind: "signed_out" });
    expect(await open(who("aal2"), id(5))).toEqual({ kind: "signed_out" });
    expect(await open(who("aal2"), SESSION.toUpperCase())).toEqual({
      kind: "open",
      operatorId: OP,
      sessionId: SESSION,
    });
  });
});

describe("console reads and writes", () => {
  it("counts today from midnight in Lagos", async () => {
    const { s } = store();
    // 2026-12-18 23:30 UTC is already the 19th in Lagos.
    const now = instant(Date.UTC(2026, 11, 18, 23, 30));
    const out = await consoleOverview({ store: s, clock: { now: () => now } })(OP);
    expect(out.paymentsToday).toBe(Date.UTC(2026, 11, 18, 23, 0));
  });

  it("pages key requests newest first", async () => {
    const { s } = store();
    const first = await consoleKeyRequests(s)(OP, null, null, 2);
    expect(first.items.map((r) => r.id)).toEqual([id(3), id(2)]);
    expect(first.next).toEqual({ at: 2000, id: id(2) });
    const second = await consoleKeyRequests(s)(OP, null, first.next, 2);
    expect(second).toMatchObject({ items: [{ id: id(1) }], next: null });
  });

  it("approves with a workspace and note, rejects with a reason, and never makes a key", async () => {
    const { s, decisions } = store();
    const decide = decideConsoleKeyRequest(s);
    const approved = await decide(OP, id(1), { approve: true, workspaceId: id(7), note: " ok " });
    expect(approved).toMatchObject({ kind: "decided", request: { id: id(1), keyId: null } });
    await decide(OP, id(2), { approve: false, reason: " Not now " });
    expect(decisions).toEqual([
      [OP, id(1), true, id(7), "ok"],
      [OP, id(2), false, null, "Not now"],
    ]);
    expect(await decide(OP, "nope", { approve: false, reason: "x" })).toEqual({
      kind: "not_found",
    });
  });

  it("passes the database's refusals through", async () => {
    const { s } = store({
      decideKeyRequest: () =>
        Promise.resolve({ kind: "conflict", message: "this key request is already decided" }),
    });
    expect(await decideConsoleKeyRequest(s)(OP, id(1), { approve: false, reason: "x" })).toEqual({
      kind: "conflict",
      message: "this key request is already decided",
    });
  });
});

describe("console payments (screen 58)", () => {
  it("counts from the chosen number of days back", async () => {
    const seen: unknown[] = [];
    const { s } = store({
      paymentCounts: (op, since) => {
        seen.push([op, since]);
        return Promise.resolve([]);
      },
    });
    await consolePaymentCounts({ store: s, clock: { now: () => instant(10 * DAY) } })(OP, 7);
    expect(seen).toEqual([[OP, instant(3 * DAY)]]);
  });

  it("lists nothing for a workspace id that isn't one", async () => {
    const { s } = store({ payments: () => Promise.reject(new Error("not asked")) });
    expect(await consolePayments(s)(OP, { workspaceId: "nope", stage: null }, null, 10)).toEqual({
      items: [],
      next: null,
    });
  });

  it("opens a payment only with a reason long enough to say why", async () => {
    const asked: unknown[] = [];
    const { s } = store({
      openPayment: (...args) => {
        asked.push(args);
        return Promise.resolve({ kind: "not_found" });
      },
    });
    const open = openConsolePayment(s);
    expect(await open(OP, id(1), "  look   ")).toMatchObject({ kind: "invalid" });
    expect(await open(OP, id(1), "x".repeat(501))).toMatchObject({ kind: "invalid" });
    expect(await open(OP, "not-an-id", "A customer asked about it")).toEqual({
      kind: "not_found",
    });
    expect(asked).toEqual([]);
    await open(OP, id(1).toUpperCase(), "  A customer asked about it  ");
    expect(asked).toEqual([[OP, id(1), "A customer asked about it"]]);
  });
});
