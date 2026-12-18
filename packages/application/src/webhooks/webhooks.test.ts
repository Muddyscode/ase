/* eslint-disable @typescript-eslint/require-await -- fakes keep the async shape of the ports. */
import { AgentId, WorkspaceId, instant } from "@ase/domain";
import { describe, expect, it } from "vitest";
import type { KeyedAgent } from "../intents/authenticate-agent";
import type { Member, MemberRole } from "../member/ports";
import type { KeyScope } from "../ports";
import type {
  AddressCheck,
  DueDelivery,
  SendResult,
  WebhookCaller,
  WebhookDeliveryRecord,
  WebhookEndpointRecord,
  WebhooksStore,
} from "./ports";
import {
  addWebhookEndpoint,
  deliverWebhooks,
  disableWebhookEndpoint,
  listWebhookDeliveries,
  listWebhookEndpoints,
  webhookBody,
  type WebhookActor,
} from "./webhooks";

const WS = WorkspaceId("00000000-0000-4000-8000-000000000001");
const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const person = (role: MemberRole): WebhookActor => ({
  kind: "person",
  member: { userId: "u1", workspaceId: WS, role } satisfies Member,
});
const key = (scopes: KeyScope[]): WebhookActor => ({
  kind: "key",
  agent: {
    agentId: AgentId(id(90)),
    workspaceId: WS,
    key: {
      keyId: "k1",
      environment: "sandbox",
      scopes,
      limitPerPaymentMinor: null,
      limitPerDayMinor: null,
      limitRequestsPerMinute: null,
    },
  } satisfies KeyedAgent,
});

function world(kind: "sandbox" | "live" = "live") {
  const endpoints: WebhookEndpointRecord[] = [];
  const authors: WebhookCaller[] = [];
  const sealed: string[] = [];
  const deliveries: WebhookDeliveryRecord[] = [];
  let n = 0;
  const store: WebhooksStore = {
    inWorkspace: (_ws, fn) =>
      fn({
        workspaceKind: async () => kind,
        endpoints: async () => [...endpoints].reverse(),
        endpoint: async (eid) => endpoints.find((e) => e.id === eid) ?? null,
        create: async (by, url, events, secret) => {
          if (endpoints.filter((e) => e.disabledAt === null).length >= 10) return null;
          n += 1;
          const e: WebhookEndpointRecord = {
            id: id(n),
            url,
            events,
            createdAt: instant(1_000 + n),
            disabledAt: null,
            disabledReason: null,
          };
          endpoints.push(e);
          authors.push(by);
          sealed.push(secret);
          return e;
        },
        disable: async (eid, reason) => {
          const i = endpoints.findIndex((e) => e.id === eid);
          if (i < 0 || endpoints[i]!.disabledAt !== null) return false;
          endpoints[i] = { ...endpoints[i]!, disabledAt: instant(9_000), disabledReason: reason };
          return true;
        },
        deliveries: async (_eid, before, limit) =>
          deliveries.filter((d) => before === null || d.id < before.id).slice(0, limit),
      }),
  };
  let check: AddressCheck = "ok";
  const deps = {
    store,
    sealer: { seal: (s: string) => `sealed:${s}`, open: (s: string) => s.slice(7) },
    crypto: { newSecret: () => "whsec_" + "s".repeat(43), sign: () => "sig" },
    guard: { check: async () => check },
  };
  return {
    deps,
    store,
    endpoints,
    authors,
    sealed,
    deliveries,
    setCheck: (c: AddressCheck) => {
      check = c;
    },
  };
}

const ADD = { url: "https://agent.example.com/hooks", events: ["intent.settled" as const] };

describe("who manages webhook addresses", () => {
  it.each([
    ["owner", "live", true],
    ["developer", "sandbox", true],
    ["developer", "live", false],
    ["approver", "sandbox", false],
    ["payer", "sandbox", false],
    ["finance_viewer", "sandbox", false],
  ] as const)("a %s in a %s workspace: %s", async (role, kind, allowed) => {
    const w = world(kind);
    const out = await addWebhookEndpoint(w.deps)(person(role), ADD);
    expect(out.kind).toBe(allowed ? "added" : "forbidden");
    expect((await listWebhookEndpoints(w.store)(person(role))).kind).toBe(
      allowed ? "endpoints" : "forbidden",
    );
  });

  it("lets a key in only with webhooks:manage, and records it as the key's", async () => {
    const w = world();
    expect((await addWebhookEndpoint(w.deps)(key(["payments:create"]), ADD)).kind).toBe(
      "forbidden",
    );
    expect((await addWebhookEndpoint(w.deps)(key(["webhooks:manage"]), ADD)).kind).toBe("added");
    expect(w.authors).toEqual([{ kind: "key", keyId: "k1" }]);
  });
});

describe("adding an address", () => {
  it("answers the secret once and stores only the sealed one", async () => {
    const w = world();
    const out = await addWebhookEndpoint(w.deps)(person("owner"), ADD);
    if (out.kind !== "added") throw new Error(out.kind);
    expect(out.secret).toMatch(/^whsec_/);
    expect(w.sealed).toEqual([`sealed:${out.secret}`]);
  });

  it("refuses when no sealing key is set", async () => {
    const w = world();
    const out = await addWebhookEndpoint({ ...w.deps, sealer: null })(person("owner"), ADD);
    expect(out.kind).toBe("unavailable");
    expect(w.endpoints).toEqual([]);
  });

  it("refuses an address that isn't public or doesn't resolve", async () => {
    const w = world();
    w.setCheck("not_public");
    expect((await addWebhookEndpoint(w.deps)(person("owner"), ADD)).kind).toBe("not_public");
    w.setCheck("unresolvable");
    expect((await addWebhookEndpoint(w.deps)(person("owner"), ADD)).kind).toBe("unresolvable");
    expect(w.endpoints).toEqual([]);
  });

  it("says when the workspace already has ten", async () => {
    const w = world();
    for (let i = 0; i < 10; i += 1) await addWebhookEndpoint(w.deps)(person("owner"), ADD);
    expect((await addWebhookEndpoint(w.deps)(person("owner"), ADD)).kind).toBe("too_many");
  });
});

describe("turning an address off", () => {
  it("records who turned it off, and says so the second time", async () => {
    const w = world();
    await addWebhookEndpoint(w.deps)(person("owner"), ADD);
    const first = await disableWebhookEndpoint(w.store)(key(["webhooks:manage"]), id(1));
    expect(first).toMatchObject({ kind: "disabled", endpoint: { disabledReason: "by_key" } });
    const again = await disableWebhookEndpoint(w.store)(person("owner"), id(1));
    expect(again.kind).toBe("already_off");
  });

  it("answers not found for a bad or unknown id", async () => {
    const w = world();
    expect((await disableWebhookEndpoint(w.store)(person("owner"), "nope")).kind).toBe("not_found");
    expect((await disableWebhookEndpoint(w.store)(person("owner"), id(5))).kind).toBe("not_found");
  });
});

describe("listing deliveries", () => {
  it("pages newest first with a cursor", async () => {
    const w = world();
    await addWebhookEndpoint(w.deps)(person("owner"), ADD);
    for (let i = 3; i >= 1; i -= 1) {
      w.deliveries.push({
        id: id(100 + i),
        event: "intent.settled",
        intentId: id(200),
        state: "delivered",
        attempts: 1,
        lastStatus: 200,
        lastError: null,
        nextAttemptAt: null,
        createdAt: instant(1_000 * i),
        deliveredAt: instant(1_000 * i),
      });
    }
    const page = await listWebhookDeliveries(w.store)(person("owner"), id(1), null, 2);
    if (page.kind !== "page") throw new Error(page.kind);
    expect(page.items.map((d) => d.id)).toEqual([id(103), id(102)]);
    expect(page.next).toEqual({ createdAt: instant(2_000), id: id(102) });
  });
});

describe("sending", () => {
  const due = (n: number): DueDelivery => ({
    id: id(300 + n),
    workspaceId: WS,
    endpointId: id(1),
    url: "https://agent.example.com/hooks",
    sealedSecret: "sealed:whsec_x",
    event: "intent.settled",
    intentId: id(400),
    intentStatus: "settled",
    createdAt: instant(Date.UTC(2030, 0, 1)),
    attempt: 1,
  });

  function sending(answers: SendResult[], checks: AddressCheck[] = []) {
    const log: string[] = [];
    const sent: { url: string; headers: Record<string, string>; body: string }[] = [];
    const deps = {
      outbox: {
        claim: async () => answers.map((_a, i) => due(i)),
        delivered: async (did: string, status: number) => {
          log.push(`delivered ${did.slice(-3)} ${status}`);
        },
        failed: async (did: string, status: number | null, error: string) => {
          log.push(`failed ${did.slice(-3)} ${status} ${error}`);
        },
      },
      sender: {
        post: async (url: string, headers: Readonly<Record<string, string>>, body: string) => {
          sent.push({ url, headers: { ...headers }, body });
          return answers[sent.length - 1]!;
        },
      },
      sealer: {
        seal: (s: string) => s,
        open: (s: string) => {
          if (!s.startsWith("sealed:")) throw new Error("bad");
          return s.slice(7);
        },
      },
      crypto: {
        newSecret: () => "x",
        sign: (secret: string, t: number, body: string) => `${secret}|${t}|${body.length}`,
      },
      guard: { check: async (): Promise<AddressCheck> => checks.shift() ?? "ok" },
      clock: { now: () => instant(Date.UTC(2030, 0, 1, 0, 0, 5)) },
    };
    return { deps, log, sent };
  }

  it("signs the exact body with the opened secret and the time", async () => {
    const s = sending([{ kind: "answered", status: 204 }]);
    expect(await deliverWebhooks(s.deps)).toEqual({ delivered: 1, failed: 0 });
    const [msg] = s.sent;
    const t = Date.UTC(2030, 0, 1, 0, 0, 5) / 1000;
    expect(msg!.headers["ase-signature"]).toBe(`t=${t},v1=whsec_x|${t}|${msg!.body.length}`);
    expect(msg!.headers["ase-delivery"]).toBe(id(300));
    expect(JSON.parse(msg!.body)).toEqual({
      id: id(300),
      event: "intent.settled",
      createdAt: "2030-01-01T00:00:00.000Z",
      intentId: id(400),
      status: "settled",
    });
    expect(msg!.body).toBe(webhookBody(due(0)));
    expect(s.log).toEqual(["delivered 300 204"]);
  });

  it("counts anything but a 2xx, and a failed send, as a failure", async () => {
    const s = sending([
      { kind: "answered", status: 301 },
      { kind: "answered", status: 500 },
      { kind: "failed", error: "timed out" },
    ]);
    expect(await deliverWebhooks(s.deps)).toEqual({ delivered: 0, failed: 3 });
    expect(s.log).toEqual([
      "failed 300 301 answered 301",
      "failed 301 500 answered 500",
      "failed 302 null timed out",
    ]);
  });

  it("never calls an address that now points somewhere private", async () => {
    const s = sending([{ kind: "answered", status: 200 }], ["not_public"]);
    await deliverWebhooks(s.deps);
    expect(s.sent).toEqual([]);
    expect(s.log).toEqual(["failed 300 null address is not public"]);
  });
});
