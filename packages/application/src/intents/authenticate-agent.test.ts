import { AgentId, WorkspaceId } from "@ase/domain";
import { describe, expect, it } from "vitest";
import type { AgentCredentials, KeyGrant, KeyHasher } from "../ports";
import { authenticateAgent, keyHasScope } from "./authenticate-agent";

// A stand-in hasher: the real SHA-256 one lives in adapters and is tested there.
const hasher: KeyHasher = {
  sha256Hex: (t) => `hash(${t})`,
  equal: (a, b) => a === b,
};

const KEY = "ase_sk_AbCdEf123456_0123456789abcdefghijABCDEFGHIJ01";
const grant: KeyGrant = {
  keyId: "key_1",
  environment: "sandbox",
  scopes: ["receipts:read"],
  limitPerPaymentMinor: 5000n,
  limitPerDayMinor: null,
  limitRequestsPerMinute: 60,
};
const creds = (over: Partial<AgentCredentials> = {}): AgentCredentials => ({
  agentId: AgentId("agent_a"),
  workspaceId: WorkspaceId("ws_a"),
  apiKeyHash: hasher.sha256Hex(KEY),
  status: "active",
  key: grant,
  ...over,
});

const auth = (found: AgentCredentials | null, seen: string[] = []) =>
  authenticateAgent(
    {
      findByKeyPrefix: (p) => {
        seen.push(p);
        return Promise.resolve(found);
      },
      findByAccessTokenHash: (h) => {
        seen.push(h);
        return Promise.resolve(found);
      },
    },
    hasher,
  );

describe("AuthenticateAgent", () => {
  it("accepts the right key, looking it up by its stored prefix", async () => {
    const seen: string[] = [];
    expect(await auth(creds(), seen)(KEY)).toEqual({
      agentId: "agent_a",
      workspaceId: "ws_a",
      key: grant,
    });
    expect(seen).toEqual(["ase_AbCdEf123456"]);
  });

  it("accepts a paused agent: the policy blocks it and the attempt is recorded", async () => {
    expect(await auth(creds({ status: "paused" }))(KEY)).not.toBeNull();
  });

  it.each([
    ["no key", null],
    ["an empty key", ""],
    ["a key with the wrong shape", "sk_live_123"],
    ["a short secret", "ase_sk_AbCdEf123456_tooshort"],
    ["a wrong secret", "ase_sk_AbCdEf123456_ZZZZZZZZZZabcdefghijABCDEFGHIJ01"],
  ])("refuses %s", async (_name, key) => {
    expect(await auth(creds())(key)).toBeNull();
  });

  it("refuses an unknown prefix", async () => {
    expect(await auth(null)(KEY)).toBeNull();
  });

  it("carries the key's own scopes, so a route can refuse what the key may not do", async () => {
    const agent = await auth(creds())(KEY);
    expect(agent).not.toBeNull();
    if (agent === null) return;
    expect(keyHasScope(agent, "receipts:read")).toBe(true);
    expect(keyHasScope(agent, "payments:create")).toBe(false);
  });
});

describe("AuthenticateAgent with an OAuth access token", () => {
  const token = `ase_at_${"A1".repeat(20)}`;
  it("looks the token's hash up, and never the key path", async () => {
    const seen: string[] = [];
    const found = {
      agentId: "a" as never,
      workspaceId: "w" as never,
      apiKeyHash: "unused",
      status: "active" as const,
      key: {
        keyId: "k",
        environment: "sandbox" as const,
        scopes: ["payments:create" as const],
        limitPerPaymentMinor: 5000n,
        limitPerDayMinor: null,
        limitRequestsPerMinute: null,
      },
    };
    const agent = await auth(found, seen)(token);
    expect(agent?.key.keyId).toBe("k");
    expect(seen).toEqual([hasher.sha256Hex(token)]);
  });
  it("finds nothing for a token the database does not know", async () => {
    expect(await auth(null)(token)).toBeNull();
  });
});
