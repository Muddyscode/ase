import { AgentId, IntentId, MandateId, Money, WorkspaceId, instant } from "@ase/domain";
import { describe, expect, it } from "vitest";
import type { StoredIntent } from "../ports";
import type { ExecTransaction, ExecutionStore } from "../rails/ports";
import {
  APPROVAL_TTL_MS,
  authenticateMember,
  expireHeldIntents,
  getIntentDetail,
  listInbox,
  memberAction,
  rejectIntent,
} from "./member";
import type { ExpiryStore, Member, MemberStore, MemberTransaction, StoredAction } from "./ports";

const NOW = instant(Date.UTC(2026, 11, 11, 9, 0));
const clock = { now: () => NOW };
const WS = WorkspaceId("ws_a");
const AGENT = AgentId("agent_a");
const USER = "6f1c2c0e-0000-4000-8000-000000000001";
const member: Member = { userId: USER, workspaceId: WS, role: "approver" };

function intentOf(overrides: Partial<StoredIntent> = {}): StoredIntent {
  return {
    id: IntentId("i1"),
    agentId: AGENT,
    mandateId: MandateId("m1"),
    idempotencyKey: "k",
    requestHash: "h",
    rail: "card",
    amount: Money.of(2_000n, "USD"),
    merchant: "vercel.com",
    payeeId: null,
    task: "Pay the Vercel invoice",
    reason: "Hosting",
    status: "awaiting_approval",
    decision: { outcome: "review", checks: [] },
    fx: null,
    createdAt: NOW,
    ...overrides,
  };
}

function world(intents: StoredIntent[], opts: { approver?: boolean } = {}) {
  const state = {
    intents: new Map(intents.map((i) => [i.id as string, i])),
    rejected: [] as { userId: string; reason: string }[],
    actions: new Map<string, StoredAction>(),
  };
  const tx: MemberTransaction = {
    inbox: (after, limit) => {
      const held = [...state.intents.values()]
        .filter((i) => i.status === "awaiting_approval")
        .sort((x, y) => y.createdAt - x.createdAt || (y.id < x.id ? -1 : 1))
        .filter(
          (i) =>
            after === null ||
            i.createdAt < after.createdAt ||
            (i.createdAt === after.createdAt && i.id < after.id),
        );
      return Promise.resolve(held.slice(0, limit).map((intent) => ({ intent, agentName: "Ops" })));
    },
    findIntentById: (id) => Promise.resolve(state.intents.get(id) ?? null),
    agentName: () => Promise.resolve("Ops"),
    decisions: () => Promise.resolve([]),
    failure: () => Promise.resolve(null),
    isApprover: () => Promise.resolve(opts.approver ?? true),
    reject: (id, _d, userId, reason) => {
      const i = state.intents.get(id);
      if (i?.status !== "awaiting_approval") return Promise.resolve(false);
      state.intents.set(id, { ...i, status: "rejected" });
      state.rejected.push({ userId, reason });
      return Promise.resolve(true);
    },
    findAction: (userId, key) => Promise.resolve(state.actions.get(`${userId}/${key}`) ?? null),
    saveAction: (userId, key, action) => {
      const k = `${userId}/${key}`;
      const earlier = state.actions.get(k);
      if (earlier !== undefined) return Promise.resolve({ action: earlier, inserted: false });
      state.actions.set(k, action);
      return Promise.resolve({ action, inserted: true });
    },
  };
  const store: MemberStore = { inWorkspace: (_ws, fn) => fn(tx) };
  return { store, state, tx };
}

describe("authenticateMember", () => {
  const directory = (rows: number) => ({
    workspacesOf: () =>
      Promise.resolve(
        Array.from({ length: rows }, (_, n) => ({
          workspaceId: WorkspaceId(`ws_${n}`),
          role: "owner" as const,
        })),
      ),
  });
  const verifier = { verify: (t: string) => Promise.resolve(t === "good" ? USER : null) };

  it("turns a good token for a member into that member", async () => {
    const out = await authenticateMember({ verifier, directory: directory(1) })("good");
    expect(out).toEqual({
      kind: "ok",
      member: { userId: USER, workspaceId: WorkspaceId("ws_0"), role: "owner" },
    });
  });

  it("refuses a missing or bad token without asking the directory", async () => {
    let asked = 0;
    const counting = {
      workspacesOf: () => {
        asked += 1;
        return Promise.resolve([]);
      },
    };
    const auth = authenticateMember({ verifier, directory: counting });
    expect(await auth(null)).toEqual({ kind: "unauthenticated" });
    expect(await auth("")).toEqual({ kind: "unauthenticated" });
    expect(await auth("bad")).toEqual({ kind: "unauthenticated" });
    expect(await auth("x".repeat(9000))).toEqual({ kind: "unauthenticated" });
    expect(asked).toBe(0);
  });

  it("refuses someone in no workspace, and someone in two", async () => {
    expect(await authenticateMember({ verifier, directory: directory(0) })("good")).toEqual({
      kind: "not_a_member",
    });
    expect(await authenticateMember({ verifier, directory: directory(2) })("good")).toEqual({
      kind: "ambiguous",
    });
  });
});

describe("authenticateMember with a named workspace", () => {
  const two = {
    workspacesOf: () =>
      Promise.resolve([
        {
          workspaceId: WorkspaceId("aaaaaaaa-0000-4000-8000-000000000001"),
          role: "owner" as const,
        },
        {
          workspaceId: WorkspaceId("bbbbbbbb-0000-4000-8000-000000000002"),
          role: "payer" as const,
        },
      ]),
  };
  const verifier = { verify: (t: string) => Promise.resolve(t === "good" ? USER : null) };
  const auth = authenticateMember({ verifier, directory: two });

  it("picks the named workspace and its role, whatever the case", async () => {
    expect(await auth("good", WorkspaceId("BBBBBBBB-0000-4000-8000-000000000002"))).toEqual({
      kind: "ok",
      member: {
        userId: USER,
        workspaceId: WorkspaceId("bbbbbbbb-0000-4000-8000-000000000002"),
        role: "payer",
      },
    });
  });

  it("refuses a workspace the person is not in", async () => {
    expect(await auth("good", WorkspaceId("cccccccc-0000-4000-8000-000000000003"))).toEqual({
      kind: "not_in_workspace",
    });
  });

  it("still needs a good token first", async () => {
    expect(await auth("bad", WorkspaceId("aaaaaaaa-0000-4000-8000-000000000001"))).toEqual({
      kind: "unauthenticated",
    });
  });
});

describe("listInbox", () => {
  const held = (n: number) =>
    intentOf({
      id: IntentId(`i${String(n).padStart(2, "0")}`),
      createdAt: instant(NOW - n * 1000),
    });

  it("pages newest first and says when there is more", async () => {
    const w = world([1, 2, 3, 4, 5].map(held));
    const list = listInbox(w.store);
    const first = await list(member, null, 2);
    expect(first.items.map((i) => i.intent.id)).toEqual(["i01", "i02"]);
    expect(first.next).not.toBeNull();
    const second = await list(member, first.next, 2);
    expect(second.items.map((i) => i.intent.id)).toEqual(["i03", "i04"]);
    const third = await list(member, second.next, 2);
    expect(third.items.map((i) => i.intent.id)).toEqual(["i05"]);
    expect(third.next).toBeNull();
  });

  it("keeps the page size between 1 and 50", async () => {
    const w = world(Array.from({ length: 60 }, (_, n) => held(n + 1)));
    expect((await listInbox(w.store)(member, null, 500)).items).toHaveLength(50);
    expect((await listInbox(w.store)(member, null, 0)).items).toHaveLength(1);
  });
});

describe("getIntentDetail", () => {
  it("joins the intent with its cards, attempts and settlements", async () => {
    const w = world([intentOf({ status: "settled" })]);
    const execTx = {
      cardsFor: () => Promise.resolve([]),
      attempts: () => Promise.resolve([]),
      settlements: () => Promise.resolve([]),
    } as unknown as ExecTransaction;
    const execution = {
      inWorkspace: <T>(_ws: WorkspaceId, fn: (tx: ExecTransaction) => Promise<T>) => fn(execTx),
    } as unknown as ExecutionStore;
    const out = await getIntentDetail({ members: w.store, execution })(member, "i1");
    expect(out?.intent.status).toBe("settled");
    expect(out?.agentName).toBe("Ops");
    expect(await getIntentDetail({ members: w.store, execution })(member, "nope")).toBeNull();
  });
});

describe("rejectIntent", () => {
  it("rejects with the person's reason, trimmed", async () => {
    const w = world([intentOf()]);
    const out = await rejectIntent(w.store)(member, "i1", "  Not this month  ");
    expect(out.kind).toBe("rejected");
    if (out.kind === "rejected") expect(out.intent.decision?.outcome).toBe("block");
    expect(w.state.rejected).toEqual([{ userId: USER, reason: "Not this month" }]);
  });

  it("needs a reason of 1 to 500 characters", async () => {
    const w = world([intentOf()]);
    expect(await rejectIntent(w.store)(member, "i1", "   ")).toEqual({ kind: "bad_reason" });
    expect(await rejectIntent(w.store)(member, "i1", "x".repeat(501))).toEqual({
      kind: "bad_reason",
    });
    expect(w.state.rejected).toEqual([]);
  });

  it("refuses someone who is not an approver, and an intent not held", async () => {
    expect(
      await rejectIntent(world([intentOf()], { approver: false }).store)(member, "i1", "No"),
    ).toEqual({ kind: "not_an_approver" });
    expect(
      await rejectIntent(world([intentOf({ status: "approved" })]).store)(member, "i1", "No"),
    ).toEqual({ kind: "not_awaiting_approval", status: "approved" });
    expect(await rejectIntent(world([]).store)(member, "i1", "No")).toEqual({ kind: "not_found" });
  });
});

describe("memberAction", () => {
  const answer = (hash: string): StoredAction => ({
    requestHash: hash,
    httpStatus: 200,
    response: { status: "approved" },
  });

  it("runs once per key, and replays the first answer", async () => {
    const w = world([]);
    let runs = 0;
    const run = () => {
      runs += 1;
      return Promise.resolve(answer("a".repeat(64)));
    };
    const act = memberAction(w.store);
    const first = await act(member, "key-0001", "a".repeat(64), run);
    const again = await act(member, "key-0001", "a".repeat(64), run);
    expect(first).toEqual({ kind: "done", action: answer("a".repeat(64)), replayed: false });
    expect(again).toEqual({ kind: "done", action: answer("a".repeat(64)), replayed: true });
    expect(runs).toBe(1);
  });

  it("refuses a used key for a different request, without running it", async () => {
    const w = world([]);
    let runs = 0;
    const act = memberAction(w.store);
    await act(member, "key-0002", "a".repeat(64), () => Promise.resolve(answer("a".repeat(64))));
    const out = await act(member, "key-0002", "b".repeat(64), () => {
      runs += 1;
      return Promise.resolve(answer("b".repeat(64)));
    });
    expect(out).toEqual({ kind: "key_reused" });
    expect(runs).toBe(0);
  });

  it("returns the stored answer when another call with the key finished first", async () => {
    const w = world([]);
    const winner = { ...answer("a".repeat(64)), response: { status: "approved", first: true } };
    const run = async () => {
      // The other call stores its answer while this one is still running.
      await w.tx.saveAction(USER, "key-0003", winner);
      return answer("a".repeat(64));
    };
    const out = await memberAction(w.store)(member, "key-0003", "a".repeat(64), run);
    expect(out).toEqual({ kind: "done", action: winner, replayed: true });
  });
});

describe("expireHeldIntents", () => {
  it("expires what is due a day after it was held, and counts what moved first", async () => {
    const asked: number[] = [];
    const store: ExpiryStore = {
      due: (before) => {
        asked.push(before);
        return Promise.resolve([
          { id: IntentId("old1"), workspaceId: WS },
          { id: IntentId("old2"), workspaceId: WS },
        ]);
      },
      expire: (_ws, id) => Promise.resolve(id === "old1"),
    };
    const out = await expireHeldIntents({ store, clock })();
    expect(out).toEqual({ expired: 1, skipped: 1 });
    expect(asked).toEqual([NOW - APPROVAL_TTL_MS]);
  });
});
