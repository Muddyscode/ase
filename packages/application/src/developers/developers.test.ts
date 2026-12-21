import { WorkspaceId, instant } from "@ase/domain";
import { describe, expect, it } from "vitest";
import type { Member, MemberRole } from "../member/ports";
import type { KeyMinter } from "../platform/ports";
import {
  askForKey,
  askFromPublicPage,
  disconnectAgent,
  listAgents,
  listKeyRequests,
  listKeys,
  makeKey,
  revokeKey,
  rotateKey,
} from "./developers";
import type { DevelopersStore, KeyRecord, KeyRequestRecord, PublicKeyRequests } from "./ports";

const WS = WorkspaceId("00000000-0000-4000-8000-000000000001");
const AGENT = "00000000-0000-4000-8000-0000000000a1";
const DESK = "00000000-0000-4000-8000-0000000000d1";
const OTHER = "00000000-0000-4000-8000-0000000000a2";
const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const as = (role: MemberRole): Member => ({ userId: "u1", workspaceId: WS, role });
const NO_LIMITS = { perPaymentMinor: null, perDayMinor: null, requestsPerMinute: null };

function world(kind: "sandbox" | "live" = "sandbox") {
  const keys: KeyRecord[] = [];
  const requests: KeyRequestRecord[] = [];
  let n = 100;
  let minted = 0;
  const minter: KeyMinter = {
    mint: () => {
      minted += 1;
      return { key: `ase_sk_secret${minted}`, prefix: `ase_p${minted}`, hash: "h" };
    },
  };
  const key = (env: "sandbox" | "live", extra: Partial<KeyRecord> = {}): KeyRecord => {
    const k: KeyRecord = {
      id: id((n += 1)),
      prefix: `ase_k${n}`,
      agentId: AGENT,
      agentName: "Buyer",
      environment: env,
      scopes: ["payments:create"],
      limits: NO_LIMITS,
      createdAt: instant(n),
      lastUsedAt: null,
      revokedAt: null,
      ...extra,
    };
    keys.push(k);
    return k;
  };
  const request = (env: "sandbox" | "live", extra: Partial<KeyRequestRecord> = {}) => {
    const r: KeyRequestRecord = {
      id: id((n += 1)),
      source: "app",
      environment: env,
      scopes: ["payments:create"],
      purpose: "Pay suppliers",
      status: "approved",
      createdAt: instant(n),
      decidedAt: instant(n),
      decisionNote: null,
      keyId: null,
      ...extra,
    };
    requests.push(r);
    return r;
  };
  const store: DevelopersStore = {
    inWorkspace: (_ws, fn) =>
      fn({
        workspaceKind: () => Promise.resolve(kind),
        keys: () => Promise.resolve([...keys].reverse()),
        agents: () =>
          Promise.resolve([
            { id: AGENT, name: "Buyer", status: "active" as const, createdAt: instant(1) },
            { id: OTHER, name: "Quiet one", status: "active" as const, createdAt: instant(2) },
          ]),
        requests: (before, limit, sandboxOnly) =>
          Promise.resolve(
            [...requests]
              .reverse()
              .filter((r) => !sandboxOnly || r.environment === "sandbox")
              .filter((r) => before === null || r.createdAt < before.createdAt)
              .slice(0, limit),
          ),
        request: (rid) => Promise.resolve(requests.find((r) => r.id === rid) ?? null),
        profile: () => Promise.resolve({ email: "ada@example.com", name: null }),
        agent: (aid) =>
          Promise.resolve(
            aid === AGENT ? { isDesk: false } : aid === DESK ? { isDesk: true } : null,
          ),
        ask: (_u, req) => {
          const r = request(req.environment, { status: "pending", decidedAt: null });
          return Promise.resolve(r.id);
        },
        createKey: (_u, rid, _a, m) => {
          const k = key("sandbox", { prefix: m.prefix });
          const i = requests.findIndex((r) => r.id === rid);
          requests[i] = { ...(requests[i] as KeyRequestRecord), keyId: k.id };
          return Promise.resolve({ kind: "made", keyId: k.id });
        },
        rotate: (_u, kid, m) => {
          const old = keys.find((k) => k.id === kid) as KeyRecord;
          return Promise.resolve({
            kind: "made",
            keyId: key(old.environment, { prefix: m.prefix }).id,
          });
        },
        revoke: (_u, kid) => {
          const i = keys.findIndex((k) => k.id === kid);
          keys[i] = { ...(keys[i] as KeyRecord), revokedAt: instant(999) };
          return Promise.resolve();
        },
      }),
  };
  return { store, minter, key, request, keys, requests };
}

describe("developers", () => {
  it("lets only owners and developers in, and shows a developer sandbox keys only", async () => {
    const w = world();
    w.key("sandbox");
    w.key("live");
    for (const role of ["approver", "payer", "finance_viewer"] as const) {
      expect(await listKeys(w.store)(as(role))).toEqual({ kind: "forbidden" });
    }
    const dev = await listKeys(w.store)(as("developer"));
    expect(dev.kind === "keys" && dev.keys.map((k) => k.environment)).toEqual(["sandbox"]);
    const owner = await listKeys(w.store)(as("owner"));
    expect(owner.kind === "keys" && owner.keys).toHaveLength(2);
  });

  it("asks for a key, naming the person by email when they gave no name", async () => {
    const w = world();
    const input = {
      purpose: "Pay suppliers",
      environment: "sandbox",
      scopes: ["receipts:read"],
    } as const;
    const out = await askForKey(w.store)(as("developer"), input);
    expect(out).toMatchObject({ kind: "asked", request: { status: "pending" } });
    expect(await askForKey(w.store)(as("developer"), { ...input, environment: "live" })).toEqual({
      kind: "forbidden",
    });
  });

  it("asks only for keys of the workspace's own kind", async () => {
    const w = world("live");
    const input = { purpose: "Test", environment: "sandbox", scopes: ["receipts:read"] } as const;
    expect(await askForKey(w.store)(as("owner"), input)).toEqual({
      kind: "wrong_environment",
      workspace: "live",
    });
    expect(await askForKey(w.store)(as("owner"), { ...input, environment: "live" })).toMatchObject({
      kind: "asked",
    });
  });

  it("pages requests, and keeps live ones from developers", async () => {
    const w = world();
    w.request("sandbox");
    w.request("live");
    w.request("sandbox");
    const dev = await listKeyRequests(w.store)(as("developer"), null, 1);
    expect(dev).toMatchObject({ kind: "page" });
    if (dev.kind !== "page") throw new Error("expected a page");
    expect(dev.items).toHaveLength(1);
    const rest = await listKeyRequests(w.store)(as("developer"), dev.next, 10);
    expect(rest.kind === "page" && rest.items.map((r) => r.environment)).toEqual(["sandbox"]);
  });

  it("makes a key once from an approved request, and shows the secret once", async () => {
    const w = world();
    const r = w.request("sandbox");
    const make = makeKey({ store: w.store, minter: w.minter });
    const out = await make(as("developer"), r.id, { agentId: AGENT, limits: NO_LIMITS });
    expect(out).toMatchObject({
      kind: "made",
      secret: "ase_sk_secret1",
      key: { prefix: "ase_p1" },
    });
    expect(await make(as("owner"), r.id, { agentId: AGENT, limits: NO_LIMITS })).toEqual({
      kind: "already_made",
    });
  });

  it("refuses a key from a waiting request, for the desk, or a live one for a developer", async () => {
    const w = world();
    const make = makeKey({ store: w.store, minter: w.minter });
    const waiting = w.request("sandbox", { status: "pending", decidedAt: null });
    expect(await make(as("owner"), waiting.id, { agentId: AGENT, limits: NO_LIMITS })).toEqual({
      kind: "not_approved",
    });
    const ok = w.request("sandbox");
    for (const agentId of [DESK, id(9999), "nope"]) {
      expect(await make(as("owner"), ok.id, { agentId, limits: NO_LIMITS })).toEqual({
        kind: "no_agent",
      });
    }
    const live = w.request("live");
    expect(await make(as("developer"), live.id, { agentId: AGENT, limits: NO_LIMITS })).toEqual({
      kind: "not_found",
    });
    expect(await make(as("owner"), "nope", { agentId: AGENT, limits: NO_LIMITS })).toEqual({
      kind: "not_found",
    });
  });

  it("lets only owners rotate and revoke; a revoked key stays revoked and can't rotate", async () => {
    const w = world();
    const k = w.key("live");
    const rotate = rotateKey({ store: w.store, minter: w.minter });
    expect(await rotate(as("developer"), k.id)).toEqual({ kind: "forbidden" });
    expect(await revokeKey(w.store)(as("developer"), k.id)).toEqual({ kind: "forbidden" });
    const rotated = await rotate(as("owner"), k.id);
    expect(rotated).toMatchObject({ kind: "made", key: { environment: "live" } });
    const revoked = await revokeKey(w.store)(as("owner"), k.id);
    expect(revoked).toMatchObject({ kind: "revoked", key: { id: k.id, revokedAt: 999 } });
    expect(await revokeKey(w.store)(as("owner"), k.id)).toEqual(revoked);
    expect(await rotate(as("owner"), k.id)).toEqual({ kind: "revoked" });
    expect(await rotate(as("owner"), id(4242))).toEqual({ kind: "not_found" });
  });

  it("limits the public form per address", async () => {
    let count = 0;
    const asked: string[] = [];
    const pub: PublicKeyRequests = {
      count: () => Promise.resolve((count += 1)),
      ask: (r) => {
        asked.push(r.email);
        return Promise.resolve();
      },
    };
    const send = askFromPublicPage(pub);
    const req = {
      name: "Ada",
      email: "ada@example.com",
      company: null,
      purpose: "Try it",
      framework: "Claude Agent SDK",
      monthlyPayments: "under_100" as const,
      callbackUrl: null,
    };
    for (let i = 0; i < 5; i++)
      expect(await send("a".repeat(64), req)).toEqual({ kind: "received" });
    expect(await send("a".repeat(64), req)).toEqual({ kind: "rate_limited" });
    expect(asked).toHaveLength(5);
  });

  it("lists agents for everyone but developers, with their live keys and last use", async () => {
    const w = world();
    w.key("sandbox", { lastUsedAt: instant(50) });
    w.key("sandbox", { lastUsedAt: instant(70), revokedAt: instant(80) });
    expect(await listAgents(w.store)(as("developer"))).toEqual({ kind: "forbidden" });
    for (const role of ["owner", "approver", "payer", "finance_viewer"] as const) {
      const out = await listAgents(w.store)(as(role));
      expect(
        out.kind === "agents" && out.agents.map((a) => [a.agent.name, a.activeKeys, a.lastUsedAt]),
      ).toEqual([
        ["Buyer", 1, 70],
        ["Quiet one", 0, null],
      ]);
    }
  });

  it("disconnects an agent by revoking all its keys, owners only, and twice changes nothing", async () => {
    const w = world();
    w.key("sandbox");
    w.key("sandbox");
    w.key("sandbox", { agentId: OTHER, agentName: "Quiet one" });
    for (const role of ["approver", "payer", "finance_viewer", "developer"] as const) {
      expect(await disconnectAgent(w.store)(as(role), AGENT)).toEqual({ kind: "forbidden" });
    }
    expect(await disconnectAgent(w.store)(as("owner"), "not-an-id")).toEqual({ kind: "not_found" });
    expect(await disconnectAgent(w.store)(as("owner"), DESK)).toEqual({ kind: "not_found" });
    const out = await disconnectAgent(w.store)(as("owner"), AGENT.toUpperCase());
    expect(out).toMatchObject({ kind: "disconnected", agent: { activeKeys: 0 } });
    expect(w.keys.filter((k) => k.revokedAt === null).map((k) => k.agentId)).toEqual([OTHER]);
    expect(await disconnectAgent(w.store)(as("owner"), AGENT)).toMatchObject({
      kind: "disconnected",
      agent: { activeKeys: 0 },
    });
  });
});
