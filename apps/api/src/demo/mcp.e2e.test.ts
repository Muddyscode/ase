/**
 * Unit 11's done-when, automated (ADR 0012, 2.8): an MCP client pays mock
 * Vercel end to end. The client talks to the Àṣẹ MCP server over the SDK's
 * in-memory transport; the server talks to the real API app (PGlite, every
 * migration, as ase_app) wired exactly as `pnpm demo` wires it; the worker
 * runs its jobs in the background; the mock issuer and mock Vercel play
 * their parts through the real signed routes.
 */
import { createHash, randomUUID } from "node:crypto";
import { mockFxProvider, postgresIntentStore, systemTimer } from "@ase/adapters";
import { approveIntent, relockFxQuote, type Clock } from "@ase/application";
import { WorkspaceId, instant } from "@ase/domain";
import { freshDatabase } from "@ase/db/test-support";
import { createAseMcpServer } from "@ase/mcp";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import type { PGlite } from "@electric-sql/pglite";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { fakeChecker } from "../test-support/fake-checker.js";
import { pgliteDatabase } from "../test-support/pglite-database.js";
import { demoApp, type Demo } from "./demo-app.js";

const clock: Clock = { now: () => instant(Date.now()) };

interface World {
  readonly workspaceId: string;
  readonly ownerId: string;
  readonly cardKey: string;
  readonly nairaKey: string;
  readonly coolingPayeeId: string;
}

let db: PGlite;
let demo: Demo;
let world: World;
let stopWorker = false;
let workerLoop: Promise<void>;

const keyFor = (twelve: string) => `ase_sk_${twelve}_${randomUUID().replaceAll("-", "")}`;
const sha = (t: string) => createHash("sha256").update(t).digest("hex");

/** A workspace as `pnpm dev:seed` makes it, plus a naira agent with a payee still cooling off. */
async function seed(): Promise<World> {
  const ws = randomUUID();
  const owner = randomUUID();
  const cardAgent = randomUUID();
  const nairaAgent = randomUUID();
  const payee = randomUUID();
  const t1 = "e2ecardagent";
  const t2 = "e2enairagent";
  const cardKey = keyFor(t1);
  const nairaKey = keyFor(t2);
  await db.transaction(async (tx) => {
    await tx.query("insert into workspaces (id, name) values ($1, 'E2E: founder tools')", [ws]);
    await tx.query("insert into auth.users (id) values ($1)", [owner]);
    await tx.query("insert into members (workspace_id, user_id, role) values ($1, $2, 'owner')", [
      ws,
      owner,
    ]);
    await tx.query(
      `insert into agents (id, workspace_id, name, api_key_hash, key_prefix)
       values ($1, $2, 'Infra agent', $3, $4), ($5, $2, 'Dispatch agent', $6, $7)`,
      [cardAgent, ws, sha(cardKey), `ase_${t1}`, nairaAgent, sha(nairaKey), `ase_${t2}`],
    );
    await tx.query(
      `insert into payees (id, workspace_id, kind, label, tags, bank_code, account_number,
         verified_name, added_by, active_from)
       values ($1, $2, 'bank_account', 'Rider: New', '{riders}', '058', '0123456789',
         'NEW RIDER', $3, now() + interval '1 day')`,
      [payee, ws, owner],
    );
    await tx.query(
      `insert into mandates (workspace_id, agent_id, version, purpose, currency, period,
         budget_minor, single_cap_minor, approval_threshold_minor, payee_rules,
         max_requests_per_hour, active_from)
       values ($1, $2, 1, 'Keep our infrastructure paid', 'USD', 'month', 40000, 20000, 10000,
         '{"card": {"mode": "allow", "merchants": ["vercel.com", "openai.com", "anthropic.com"]}}',
         60, now() - interval '1 day'),
              ($1, $3, 1, 'Pay our delivery riders', 'NGN', 'week', 20000000, 500000, 400000,
         '{"transfer": {"payeeIds": [], "tags": ["riders"]}}', 60, now() - interval '1 day')`,
      [ws, cardAgent, nairaAgent],
    );
    // N1,000,000.00 of sandbox naira in the wallet, as the dev seed does.
    const txn = randomUUID();
    await tx.query(
      `insert into ledger_accounts (workspace_id, kind, currency)
       values ($1, 'external', 'NGN'), ($1, 'wallet', 'NGN')`,
      [ws],
    );
    await tx.query(
      `insert into ledger_entries (workspace_id, txn_id, account_id, amount_minor, currency)
       select $1, $2, a.id, case a.kind when 'external' then -100000000 else 100000000 end, 'NGN'
       from ledger_accounts a where a.workspace_id = $1`,
      [ws, txn],
    );
  });
  return { workspaceId: ws, ownerId: owner, cardKey, nairaKey, coolingPayeeId: payee };
}

async function mcpClient(agentKey: string): Promise<Client> {
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
  const server = createAseMcpServer({
    apiUrl: "http://ase.test",
    agentKey,
    fetch: async (url, init) => await demo.app.request(url, init),
    pollMs: 50,
    waitMs: 8_000,
  });
  await server.connect(serverSide);
  const client = new Client({ name: "e2e", version: "0" });
  await client.connect(clientSide);
  return client;
}

async function call(client: Client, name: string, args: Record<string, unknown> = {}) {
  const r = await client.callTool({ name, arguments: args });
  const content = r.content as { type: string; text: string }[];
  return { text: content.map((c) => c.text).join("\n"), isError: r.isError === true };
}

const intentIdIn = (text: string): string => {
  const m = /Intent ([0-9a-f-]{36})/.exec(text);
  if (m === null) throw new Error(`no intent id in: ${text}`);
  return m[1] as string;
};

async function until(check: () => Promise<boolean>, ms = 10_000): Promise<void> {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (await check()) return;
    await new Promise((r) => setTimeout(r, 50));
  }
  throw new Error("timed out waiting");
}

beforeAll(async () => {
  db = await freshDatabase({ nightPayments: true });
  world = await seed();
  demo = demoApp(pgliteDatabase(db), {
    clock,
    checker: fakeChecker(),
    invoices: [
      {
        ref: "INV-2026-12",
        description: "Vercel Pro, December 2026",
        amountMinor: 2_000n,
        currency: "USD",
      },
      {
        ref: "INV-2026-12-USAGE",
        description: "Vercel usage, December 2026",
        amountMinor: 1_500n,
        currency: "USD",
      },
    ],
  });
  // The worker loop, as `pnpm demo` runs it.
  workerLoop = (async () => {
    while (!stopWorker) {
      const ran = await demo.runWorkerOnce();
      if (ran.length === 0) await new Promise((r) => setTimeout(r, 20));
    }
  })();
}, 60_000);

afterAll(async () => {
  stopWorker = true;
  await workerLoop;
});

describe("Claude pays mock Vercel through MCP", () => {
  let client: Client;
  let intentId: string;

  it("lists the six tools", async () => {
    client = await mcpClient(world.cardKey);
    const { tools } = await client.listTools();
    expect(tools.map((t) => t.name).sort()).toEqual([
      "check_budget",
      "get_intent_status",
      "get_receipt",
      "list_payees",
      "pay_checkout",
      "request_spend",
    ]);
  });

  it("shows the budget, read live", async () => {
    const r = await call(client, "check_budget");
    expect(r.isError).toBe(false);
    expect(r.text).toContain("Budget $400.00; committed $0.00");
    expect(r.text).toContain("above $100.00 a person must approve");
  });

  const spend = {
    requestRef: "vercel-pro-2026-12",
    rail: "card",
    amount: "20.00",
    currency: "USD",
    merchant: "vercel.com",
    task: "Pay this month's Vercel invoice INV-2026-12",
    reason: "Vercel hosts our product; the Pro plan renews monthly",
  };

  it("holds the first payment to a new merchant for a person", async () => {
    const r = await call(client, "request_spend", spend);
    expect(r.text).toContain("Held for a person to approve");
    expect(r.text).toContain("Do not retry or rephrase");
    intentId = intentIdIn(r.text);
  });

  it("a retry with the same requestRef is the same intent, never a second", async () => {
    const r = await call(client, "request_spend", spend);
    expect(intentIdIn(r.text)).toBe(intentId);
    const rows = await db.query<{ n: number }>(
      "select count(*)::int as n from spend_intents where workspace_id = $1",
      [world.workspaceId],
    );
    expect(rows.rows[0]?.n).toBe(1);
  });

  it("the owner approves; the card follows, and the agent sees its last 4 only", async () => {
    const store = postgresIntentStore(pgliteDatabase(db));
    const relock = relockFxQuote({
      store,
      clock,
      fx: mockFxProvider({ now: () => clock.now() }),
      timer: systemTimer,
    });
    const approve = approveIntent({ store, clock, relock: (ws, id) => relock(ws, id) });
    const out = await approve(
      WorkspaceId(world.workspaceId),
      intentId,
      world.ownerId,
      "Invoice checked",
    );
    expect(out.kind).toBe("approved");

    let status = "";
    await until(async () => {
      status = (await call(client, "get_intent_status", { intentId })).text;
      return status.includes("Status: card_issued");
    });
    expect(status).toMatch(/card ending \d{4} is ready, for vercel\.com only, up to \$20\.00/);
    const card = [...demo.worker.mockIssuers.flatMap((i) => [...i.cards.values()])].find(
      (c) => c.metadata.intentId === intentId,
    );
    expect(card).toBeDefined();
    expect(status).not.toContain(card?.number ?? "never");
  });

  it("pays the invoice at mock Vercel's checkout; the card number never reaches the agent", async () => {
    const r = await call(client, "pay_checkout", { intentId, orderRef: "INV-2026-12" });
    expect(r.isError).toBe(false);
    expect(r.text).toContain("Paid.");
    expect(demo.merchant.invoice("INV-2026-12")?.status).toBe("paid");
    const card = demo.worker.mockIssuers
      .flatMap((i) => [...i.cards.values()])
      .find((c) => c.metadata.intentId === intentId);
    expect(r.text).not.toContain(card?.number ?? "never");
    expect(card?.captured).toBe(2_000n);
  });

  it("a second checkout sends nothing and charges nothing", async () => {
    const r = await call(client, "pay_checkout", { intentId, orderRef: "INV-2026-12" });
    expect(r.text).toContain("Already paid");
    const card = demo.worker.mockIssuers
      .flatMap((i) => [...i.cards.values()])
      .find((c) => c.metadata.intentId === intentId);
    expect(card?.captured).toBe(2_000n);
  });

  it("settles: the ledger balances and the hold is released", async () => {
    await until(async () =>
      (await call(client, "get_intent_status", { intentId })).text.includes("Status: settled"),
    );
    const unbalanced = await db.query(
      `select txn_id from ledger_entries where workspace_id = $1
       group by txn_id, currency having sum(amount_minor) <> 0`,
      [world.workspaceId],
    );
    expect(unbalanced.rows).toEqual([]);
    const held = await db.query<{ total: string }>(
      `select coalesce(sum(e.amount_minor), 0)::text as total
       from ledger_entries e join ledger_accounts a on a.id = e.account_id
       where a.workspace_id = $1 and a.kind = 'hold'`,
      [world.workspaceId],
    );
    expect(held.rows[0]?.total).toBe("0");
  });

  it("returns a sealed receipt whose every signature the MCP server verified", async () => {
    let r = { text: "", isError: false };
    await until(async () => {
      r = await call(client, "get_receipt", { intentId });
      return (
        r.text.includes("every hash and Ed25519 signature verified") && r.text.includes('"settled"')
      );
    });
    expect(r.isError).toBe(false);
    expect(r.text).not.toContain("VERIFICATION FAILED");
  });

  it("the next purchase from the same merchant is approved with a card in under 3 seconds", async () => {
    const started = Date.now();
    const r = await call(client, "request_spend", {
      ...spend,
      requestRef: "vercel-usage-2026-12",
      amount: "15.00",
      task: "Pay Vercel usage invoice INV-2026-12-USAGE",
    });
    const elapsed = Date.now() - started;
    expect(r.text).toContain("Status: card_issued");
    expect(elapsed).toBeLessThan(3_000);
    const paid = await call(client, "pay_checkout", {
      intentId: intentIdIn(r.text),
      orderRef: "INV-2026-12-USAGE",
    });
    expect(paid.text).toContain("Paid.");
  });
});

describe("refusals through MCP come back with reasons and no card", () => {
  const base = { rail: "card", currency: "USD", task: "Buy a tool", reason: "We need it" };

  it("a merchant the mandate does not allow is blocked", async () => {
    const client = await mcpClient(world.cardKey);
    const r = await call(client, "request_spend", {
      ...base,
      requestRef: "blocked-merchant",
      amount: "5.00",
      merchant: "not-allowed.example",
    });
    expect(r.text).toContain("Status: blocked");
    expect(r.text).toContain("Do not rephrase and retry");
    expect(r.text).not.toContain("card ending");
  });

  it("an amount over the single-payment cap is blocked", async () => {
    const client = await mcpClient(world.cardKey);
    const r = await call(client, "request_spend", {
      ...base,
      requestRef: "over-cap",
      amount: "300.00",
      merchant: "openai.com",
    });
    expect(r.text).toContain("Status: blocked");
  });

  it("an amount above the approval threshold is held for a person", async () => {
    const client = await mcpClient(world.cardKey);
    const r = await call(client, "request_spend", {
      ...base,
      requestRef: "above-threshold",
      amount: "150.00",
      merchant: "anthropic.com",
    });
    expect(r.text).toContain("Status: awaiting_approval");
  });

  it("a payee still cooling off is listed as such, and a transfer to it is refused", async () => {
    const client = await mcpClient(world.nairaKey);
    const payees = await call(client, "list_payees");
    expect(payees.text).toContain("Rider: New");
    expect(payees.text).toContain("ending 6789");
    expect(payees.text).toContain("cannot be paid yet");
    expect(payees.text).not.toContain("0123456789");
    const r = await call(client, "request_spend", {
      requestRef: "rider-new-1",
      rail: "transfer",
      amount: "2000.00",
      currency: "NGN",
      payeeId: world.coolingPayeeId,
      task: "Pay a rider for today's deliveries",
      reason: "Riders are paid daily",
    });
    expect(r.text).toContain("Status: blocked");
  });

  it("a bad amount is refused before anything is sent", async () => {
    const client = await mcpClient(world.cardKey);
    const r = await call(client, "request_spend", {
      ...base,
      requestRef: "bad-amount",
      amount: "20.005",
      merchant: "vercel.com",
    });
    expect(r.isError).toBe(true);
    expect(r.text).toContain("at most 2 decimal places");
  });
});

describe("the remote MCP endpoint (ADR 0019, step 1)", () => {
  const remote = (headers: Record<string, string>, body: unknown, method = "POST") =>
    demo.app.request("http://ase.test/mcp", {
      method,
      headers: {
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
        ...headers,
      },
      ...(method === "POST" ? { body: JSON.stringify(body) } : {}),
    });

  it("answers an MCP client over HTTP with the agent's key", async () => {
    const client = new Client({ name: "remote-e2e", version: "0" });
    await client.connect(
      new StreamableHTTPClientTransport(new URL("http://ase.test/mcp"), {
        requestInit: { headers: { authorization: `Bearer ${world.cardKey}` } },
        fetch: async (url, init) => await demo.app.request(String(url), init),
      }),
    );
    const { tools } = await client.listTools();
    expect(tools).toHaveLength(6);
    const r = await call(client, "check_budget");
    expect(r.isError).toBe(false);
    expect(r.text).toContain("Budget $400.00");
    await client.close();
  });

  it("refuses without a key, with a bad key, and with anything but POST", async () => {
    const ping = { jsonrpc: "2.0", id: 1, method: "ping" };
    const none = await remote({}, ping);
    expect(none.status).toBe(401);
    expect(none.headers.get("www-authenticate")).toContain("Bearer");
    expect((await remote({ authorization: "Bearer not-a-key" }, ping)).status).toBe(401);
    const get = await remote({ authorization: `Bearer ${world.cardKey}` }, null, "GET");
    expect(get.status).toBe(405);
    expect(get.headers.get("allow")).toBe("POST");
  });

  it("lets the API refuse a well-formed key it does not know", async () => {
    const stranger = keyFor("strangeragnt");
    const res = await remote(
      { authorization: `Bearer ${stranger}` },
      {
        jsonrpc: "2.0",
        id: 2,
        method: "tools/call",
        params: { name: "check_budget", arguments: {} },
      },
    );
    expect(res.status).toBe(200);
    const json = (await res.json()) as {
      result: { isError?: boolean; content: { text: string }[] };
    };
    expect(json.result.isError).toBe(true);
    expect(json.result.content[0]?.text).toContain("unauthorized");
  });

  it("refuses a body that is too big", async () => {
    const res = await remote(
      { authorization: `Bearer ${world.cardKey}` },
      { jsonrpc: "2.0", id: 3, method: "ping", params: { pad: "x".repeat(70_000) } },
    );
    expect(res.status).toBe(413);
  });
});
