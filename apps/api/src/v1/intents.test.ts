/**
 * POST /v1/intents and GET /v1/intents/:id against a real schema (PGlite,
 * every migration, connected as ase_app). ADR 0006, section 4.
 */
import { createHash, randomUUID } from "node:crypto";
import type { Clock } from "@ase/application";
import { intentResponse, errorResponse } from "@ase/contracts";
import { INTENT_TRANSITIONS, instant } from "@ase/domain";
import { freshDatabase, seedWorkspace, type SeededWorkspace } from "@ase/db/test-support";
import type { PGlite } from "@electric-sql/pglite";
import type { Hono } from "hono";
import { beforeAll, describe, expect, it } from "vitest";
import { createApp } from "../create-app.js";
import { buildDeps } from "../deps.js";
import { fakeChecker, type FakeChecker } from "../test-support/fake-checker.js";
import { pgliteDatabase } from "../test-support/pglite-database.js";

const DAY_MS = 86_400_000;
// Two days ahead, so payees seeded "now" are past their cooling-off.
const clock: Clock = { now: () => instant(Date.now() + 2 * DAY_MS) };

let db: PGlite;
let app: Hono;
let checker: FakeChecker;
let a: SeededWorkspace;
let b: SeededWorkspace;

const ALNUM = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789";
const randomAlnum = (n: number) =>
  Array.from({ length: n }, () => ALNUM[Math.floor(Math.random() * ALNUM.length)]).join("");

interface AgentOptions {
  readonly workspace?: SeededWorkspace;
  readonly status?: "active" | "paused";
  readonly mandate?: "usd-infra" | "ngn-payouts" | "none";
}

/** A new agent with a key we know, and (by default) a USD infrastructure mandate. */
async function makeAgent(opts: AgentOptions = {}): Promise<{ key: string; agentId: string }> {
  const ws = opts.workspace ?? a;
  const twelve = randomAlnum(12);
  const key = `ase_sk_${twelve}_${randomAlnum(32)}`;
  const agentId = randomUUID();
  await db.transaction(async (tx) => {
    await tx.query(
      `insert into agents (id, workspace_id, name, api_key_hash, key_prefix, status)
       values ($1, $2, 'Test agent', $3, $4, $5)`,
      [
        agentId,
        ws.workspaceId,
        createHash("sha256").update(key).digest("hex"),
        `ase_${twelve}`,
        opts.status ?? "active",
      ],
    );
    const mandate = opts.mandate ?? "usd-infra";
    // Earlier payments, 40 days ago (outside every budget window), so the
    // first-payment anomaly check (ADR 0007) does not send every test's
    // payment to a person. Transfers settled, so the payee is known too
    // (ADR 0016 rule 13).
    const history = async (rail: string, currency: string, minors: number[], target: string) => {
      for (const minor of minors) {
        await tx.query(
          `insert into spend_intents (workspace_id, agent_id, mandate_id, idempotency_key,
             request_hash, rail, amount_minor, currency, merchant, payee_id, task, reason,
             status, created_at)
           select $1, $2, m.id, $3, $4, $5, $6, $7, $8, $9, 'Earlier', 'Earlier', $10,
             now() - interval '40 days'
           from mandates m where m.agent_id = $2`,
          [
            ws.workspaceId,
            agentId,
            `history-${randomUUID()}`,
            "0".repeat(64),
            rail,
            minor,
            currency,
            rail === "card" ? target : null,
            rail === "card" ? null : target,
            rail === "card" ? "approved" : "settled",
          ],
        );
      }
    };
    if (mandate === "usd-infra") {
      await tx.query(
        `insert into mandates (workspace_id, agent_id, version, purpose, currency, period,
           budget_minor, single_cap_minor, approval_threshold_minor, payee_rules,
           max_requests_per_hour, active_from)
         values ($1, $2, 1, 'Keep our infrastructure paid', 'USD', 'month', 40000, 20000,
           10000, '{"card": {"mode": "allow", "merchants": ["vercel.com", "openai.com"]}}',
           60, now() - interval '1 day')`,
        [ws.workspaceId, agentId],
      );
      await history("card", "USD", [9000, 9100, 9200], "vercel.com");
    } else if (mandate === "ngn-payouts") {
      await tx.query(
        `insert into mandates (workspace_id, agent_id, version, purpose, currency, period,
           budget_minor, single_cap_minor, approval_threshold_minor, payee_rules,
           max_requests_per_hour, active_from)
         values ($1, $2, 1, 'Rider payouts', 'NGN', 'week', 20000000, 500000, 400000,
           $3, 60, now() - interval '1 day')`,
        [
          ws.workspaceId,
          agentId,
          JSON.stringify({ transfer: { payeeIds: [ws.payeeId], tags: [] } }),
        ],
      );
      await history("transfer", "NGN", [350000, 350000, 350000], ws.payeeId);
    }
  });
  return { key, agentId };
}

const card = (minor: string, merchant = "vercel.com") => ({
  rail: "card",
  amount: { minor, currency: "USD" },
  merchant,
  task: "Renew the Vercel Pro plan",
  reason: "The plan renews today",
});

async function post(
  key: string | null,
  body: unknown,
  idem: string | null = randomUUID(),
  extra = {},
) {
  const headers: Record<string, string> = { "content-type": "application/json", ...extra };
  if (key !== null) headers["authorization"] = `Bearer ${key}`;
  if (idem !== null) headers["idempotency-key"] = idem;
  return await app.request("/v1/intents", {
    method: "POST",
    headers,
    body: typeof body === "string" ? body : JSON.stringify(body),
  });
}

const get = async (key: string, id: string) =>
  await app.request(`/v1/intents/${id}`, { headers: { authorization: `Bearer ${key}` } });

const count = async (sql: string, params: unknown[]) =>
  Number((await db.query<{ n: string }>(sql, params)).rows[0]?.n);

/** Intents this test made: the seeded history is 40 days old. */
const intentsFor = (agentId: string) =>
  count(
    `select count(*)::text as n from spend_intents
     where agent_id = $1 and created_at > now() - interval '30 days'`,
    [agentId],
  );

async function errorCode(res: Response): Promise<string> {
  return errorResponse.parse(await res.json()).error.code;
}

beforeAll(async () => {
  db = await freshDatabase({ nightPayments: true });
  a = await seedWorkspace(db, "Workspace A");
  b = await seedWorkspace(db, "Workspace B");
  checker = fakeChecker();
  app = createApp(buildDeps(pgliteDatabase(db), { clock, checker }));
});

describe("POST /v1/intents: the done-when test", () => {
  it("the same Idempotency-Key twice returns the same intent and stores one row", async () => {
    const { key, agentId } = await makeAgent();
    const idem = randomUUID();

    const first = await post(key, card("2000"), idem);
    const second = await post(key, card("2000"), idem);

    expect(first.status).toBe(201);
    expect(second.status).toBe(201);
    expect(first.headers.get("idempotent-replayed")).toBeNull();
    expect(second.headers.get("idempotent-replayed")).toBe("true");
    const one = intentResponse.parse(await first.json());
    const two = intentResponse.parse(await second.json());
    expect(two).toEqual(one);
    expect(one.status).toBe("approved");
    expect(await intentsFor(agentId)).toBe(1);
  });

  it("treats the same body with keys in another order as the same request", async () => {
    const { key, agentId } = await makeAgent();
    const idem = randomUUID();
    const body = card("2000");
    const reordered = {
      reason: body.reason,
      task: body.task,
      merchant: body.merchant,
      amount: { currency: "USD", minor: "2000" },
      rail: "card",
    };
    await post(key, body, idem);
    const replay = await post(key, reordered, idem);
    expect(replay.headers.get("idempotent-replayed")).toBe("true");
    expect(await intentsFor(agentId)).toBe(1);
  });

  it("20 identical requests at once make one intent", async () => {
    const { key, agentId } = await makeAgent();
    const idem = randomUUID();
    const responses = await Promise.all(
      Array.from({ length: 20 }, () => post(key, card("2000"), idem)),
    );
    const ids = new Set<string>();
    for (const res of responses) {
      // 202 for those that arrive while the first is with Claude (ADR 0007, 2.6).
      expect([201, 202]).toContain(res.status);
      ids.add(intentResponse.parse(await res.json()).id);
    }
    expect(ids.size).toBe(1);
    expect(responses.filter((r) => r.headers.get("idempotent-replayed") === null)).toHaveLength(1);
    expect(await intentsFor(agentId)).toBe(1);
  });

  it("the same key with a different body is 422 idempotency_key_reused", async () => {
    const { key, agentId } = await makeAgent();
    const idem = randomUUID();
    await post(key, card("2000"), idem);
    const res = await post(key, card("2001"), idem);
    expect(res.status).toBe(422);
    expect(await errorCode(res)).toBe("idempotency_key_reused");
    expect(await intentsFor(agentId)).toBe(1);
  });

  it("keys are per agent: another agent may use the same key", async () => {
    const one = await makeAgent();
    const two = await makeAgent();
    const idem = randomUUID();
    const x = intentResponse.parse(await (await post(one.key, card("2000"), idem)).json());
    const y = intentResponse.parse(await (await post(two.key, card("2000"), idem)).json());
    expect(x.id).not.toBe(y.id);
  });
});

describe("POST /v1/intents: decisions", () => {
  it("asks for approval above the threshold", async () => {
    const { key } = await makeAgent();
    const body = intentResponse.parse(await (await post(key, card("15000"))).json());
    expect(body.status).toBe("awaiting_approval");
    expect(body.decision?.outcome).toBe("review");
  });

  it("blocks a merchant not on the list, as a 201 with every check", async () => {
    const { key } = await makeAgent();
    const res = await post(key, card("2000", "shady.example"));
    expect(res.status).toBe(201);
    const body = intentResponse.parse(await res.json());
    expect(body.status).toBe("blocked");
    expect(body.decision?.checks.map((c) => c.code)).toContain("merchant_not_allowed");
  });

  it("blocks once the period budget is spent, counting approved intents", async () => {
    const { key } = await makeAgent();
    // Budget $400: two approved $90 payments and one $200 that awaits approval
    // still leave room; awaiting approval is not committed spend.
    // Different amounts, so none looks like a duplicate (ADR 0007, 2.3).
    for (const minor of ["9000", "9001"]) {
      expect(intentResponse.parse(await (await post(key, card(minor))).json()).status).toBe(
        "approved",
      );
    }
    const big = intentResponse.parse(await (await post(key, card("20000"))).json());
    expect(big.status).toBe("awaiting_approval");
    // 18000 spent + 9000 = 27000 <= 40000: approved. Then 18000 more would be 45000.
    expect(intentResponse.parse(await (await post(key, card("9002"))).json()).status).toBe(
      "approved",
    );
    const over = intentResponse.parse(await (await post(key, card("18000"))).json());
    expect(over.status).toBe("blocked");
    expect(over.decision?.checks.map((c) => c.code)).toContain("over_period_budget");
  });

  it("blocks an agent with no mandate, and keeps the record", async () => {
    const { key, agentId } = await makeAgent({ mandate: "none" });
    const body = intentResponse.parse(await (await post(key, card("2000"))).json());
    expect(body.status).toBe("blocked");
    expect(body.decision?.checks.map((c) => c.code)).toContain("mandate_inactive");
    expect(await intentsFor(agentId)).toBe(1);
  });

  it("blocks a paused agent rather than refusing to listen", async () => {
    const { key } = await makeAgent({ status: "paused" });
    const body = intentResponse.parse(await (await post(key, card("2000"))).json());
    expect(body.status).toBe("blocked");
    expect(body.decision?.checks.map((c) => c.code)).toContain("agent_paused");
  });

  it("approves a transfer to a saved payee past cooling-off", async () => {
    const { key } = await makeAgent({ mandate: "ngn-payouts" });
    const res = await post(key, {
      rail: "transfer",
      amount: { minor: "350000", currency: "NGN" },
      payeeId: a.payeeId,
      task: "Pay rider for order 4821",
      reason: "Delivered",
    });
    const body = intentResponse.parse(await res.json());
    expect(body.status).toBe("approved");
    expect(body.payeeId).toBe(a.payeeId);
  });

  it.each([
    ["another workspace's payee", () => b.payeeId],
    ["a payee that never existed", () => randomUUID()],
  ])("records and blocks %s, which it cannot even see", async (_label, named) => {
    const { key, agentId } = await makeAgent({ mandate: "ngn-payouts" });
    const payeeId = named();
    const res = await post(key, {
      rail: "transfer",
      amount: { minor: "350000", currency: "NGN" },
      payeeId,
      task: "Pay rider",
      reason: "Delivered",
    });
    expect(res.status).toBe(201);
    const body = intentResponse.parse(await res.json());
    expect(body.status).toBe("blocked");
    expect(body.payeeId).toBe(payeeId);
    expect(body.decision?.checks.map((c) => c.code)).toContain("payee_not_allowed");
    expect(await intentsFor(agentId)).toBe(1);
  });
});

describe("POST /v1/intents: refusals before any decision", () => {
  it("401 without a key, with a malformed key, and with a wrong secret", async () => {
    const { key } = await makeAgent();
    const wrong = key.slice(0, -1) + (key.endsWith("A") ? "B" : "A");
    for (const k of [null, "nonsense", wrong]) {
      const res = await post(k, card("2000"));
      expect(res.status).toBe(401);
      expect(await errorCode(res)).toBe("unauthorized");
    }
  });

  it("415 for a body that is not JSON by type", async () => {
    const { key } = await makeAgent();
    const res = await post(key, card("2000"), randomUUID(), { "content-type": "text/plain" });
    expect(res.status).toBe(415);
  });

  it("413 above 16 KB", async () => {
    const { key } = await makeAgent();
    const res = await post(key, { ...card("2000"), task: "x".repeat(17 * 1024) });
    expect(res.status).toBe(413);
    expect(await errorCode(res)).toBe("payload_too_large");
  });

  it("400 without an Idempotency-Key", async () => {
    const { key } = await makeAgent();
    const res = await post(key, card("2000"), null);
    expect(res.status).toBe(400);
    expect(await errorCode(res)).toBe("idempotency_key_required");
  });

  it.each([
    ["invalid JSON", "{"],
    ["a float amount", { ...card("2000"), amount: { minor: 20.5, currency: "USD" } }],
    ["a negative amount", card("-1")],
    ["an extra field", { ...card("2000"), bankAccount: "0123456789" }],
    ["a card with a payee", { ...card("2000"), payeeId: randomUUID() }],
    ["an unknown rail", { ...card("2000"), rail: "crypto" }],
  ])("400 validation_failed for %s, and nothing stored", async (_label, body) => {
    const { key, agentId } = await makeAgent();
    const res = await post(key, body);
    expect(res.status).toBe(400);
    expect(await errorCode(res)).toBe("validation_failed");
    expect(await intentsFor(agentId)).toBe(0);
  });
});

describe("GET /v1/intents/:id", () => {
  it("returns the agent's own intent", async () => {
    const { key } = await makeAgent();
    const created = intentResponse.parse(await (await post(key, card("2000"))).json());
    const res = await get(key, created.id);
    expect(res.status).toBe(200);
    expect(intentResponse.parse(await res.json())).toEqual({
      ...created,
      card: null,
      failure: null,
    });
  });

  it("404 for another workspace's intent, another agent's, and a non-uuid", async () => {
    const owner = await makeAgent();
    const created = intentResponse.parse(await (await post(owner.key, card("2000"))).json());
    const sameWorkspace = await makeAgent();
    const otherWorkspace = await makeAgent({ workspace: b });
    for (const [key, id] of [
      [sameWorkspace.key, created.id],
      [otherWorkspace.key, created.id],
      [owner.key, "not-a-uuid"],
      [owner.key, randomUUID()],
    ] as const) {
      const res = await get(key, id);
      expect(res.status).toBe(404);
      expect(await errorCode(res)).toBe("not_found");
    }
  });
});

describe("the lifecycle in code matches the lifecycle in the database", () => {
  it("INTENT_TRANSITIONS equals app.intent_transitions", async () => {
    const rows = (
      await db.query<{ from_status: string; to_status: string }>(
        "select from_status, to_status from app.intent_transitions",
      )
    ).rows.map((r) => `${r.from_status}->${r.to_status}`);
    const code = INTENT_TRANSITIONS.map(([from, to]) => `${from}->${to}`);
    expect(new Set(rows)).toEqual(new Set(code));
  });
});

describe("without a database", () => {
  it("answers 503 unavailable on /v1 and keeps /health", async () => {
    const bare = createApp();
    expect((await bare.request("/v1/intents", { method: "POST" })).status).toBe(503);
    expect((await bare.request("/health")).status).toBe(200);
  });
});

describe("Reviewer findings (Unit 5)", () => {
  it.each([
    ["a card in naira", { ...card("2000"), amount: { minor: "2000", currency: "NGN" } }],
    [
      "a transfer in dollars",
      {
        rail: "transfer",
        amount: { minor: "2000", currency: "USD" },
        payeeId: randomUUID(),
        task: "Pay",
        reason: "Due",
      },
    ],
    ["a NUL in the task", { ...card("2000"), task: "Renew\u0000plan" }],
  ])("400, not 500, for %s, and nothing stored", async (_label, body) => {
    const { key, agentId } = await makeAgent();
    const res = await post(key, body);
    expect(res.status).toBe(400);
    expect(await errorCode(res)).toBe("validation_failed");
    expect(await intentsFor(agentId)).toBe(0);
  });

  it("stores the merchant the card will be locked to, not the agent's spelling", async () => {
    const { key } = await makeAgent();
    const body = intentResponse.parse(
      await (await post(key, card("2000", " WWW.Vercel.COM "))).json(),
    );
    expect(body.status).toBe("approved");
    expect(body.merchant).toBe("vercel.com");
  });

  it("a replay is byte-for-byte the first answer", async () => {
    const { key } = await makeAgent();
    const idem = randomUUID();
    const first = await (await post(key, card("2000"), idem)).text();
    const second = await (await post(key, card("2000"), idem)).text();
    expect(second).toBe(first);
  });

  it("accepts the Bearer scheme in any case", async () => {
    const { key } = await makeAgent();
    const res = await app.request("/v1/intents", {
      method: "POST",
      headers: {
        authorization: `bearer ${key}`,
        "content-type": "application/json",
        "idempotency-key": randomUUID(),
      },
      body: JSON.stringify(card("2000")),
    });
    expect(res.status).toBe(201);
  });
});

describe("Unit 6: the intent check (ADR 0007)", () => {
  it("an approval carries thirteen checks in order, the intent, anomaly and FX checks last", async () => {
    const { key } = await makeAgent();
    const body = intentResponse.parse(await (await post(key, card("2000"))).json());
    expect(body.status).toBe("approved");
    expect(body.decision?.checks.map((c) => c.rule).slice(8)).toEqual([
      "intent_match",
      "anomaly_amount",
      "anomaly_duplicate",
      "anomaly_first_payee",
      "fx_rate",
    ]);
    expect(body.decision?.checks).toHaveLength(13);
  });

  it("a hard block never asks Claude", async () => {
    const { key } = await makeAgent();
    const before = checker.calls;
    await post(key, card("2000", "shady.example"));
    expect(checker.calls).toBe(before);
  });

  it("'inconsistent' blocks, and the verdict is cached for the same question", async () => {
    const { key } = await makeAgent();
    checker.answer = {
      result: "inconsistent",
      reason: "Not infrastructure.",
      model: "m",
      cached: false,
    };
    try {
      const first = intentResponse.parse(
        await (await post(key, { ...card("2000"), task: "Buy a yacht" })).json(),
      );
      expect(first.status).toBe("blocked");
      const before = checker.calls;
      const again = intentResponse.parse(
        await (await post(key, { ...card("2100"), task: "  BUY a yacht " })).json(),
      );
      expect(again.status).toBe("blocked");
      expect(checker.calls).toBe(before);
      const match = again.decision?.checks.find((c) => c.rule === "intent_match");
      expect(match?.details).toMatchObject({ cached: true, reason: "Not infrastructure." });
    } finally {
      checker.answer = {
        result: "consistent",
        reason: "Fits the purpose.",
        model: "fake-model",
        cached: false,
      };
    }
  });

  it("the first payment to a merchant goes to a person", async () => {
    const { key } = await makeAgent();
    const body = intentResponse.parse(await (await post(key, card("2000", "openai.com"))).json());
    expect(body.status).toBe("awaiting_approval");
    expect(body.decision?.checks.map((c) => c.code)).toContain("first_payment_to_target");
  });

  it("with no Claude key configured every check fails closed to review", async () => {
    const noKey = createApp(buildDeps(pgliteDatabase(db), { clock }));
    const { key } = await makeAgent();
    const res = await noKey.request("/v1/intents", {
      method: "POST",
      headers: {
        authorization: `Bearer ${key}`,
        "content-type": "application/json",
        "idempotency-key": randomUUID(),
      },
      body: JSON.stringify(card("2000")),
    });
    const body = intentResponse.parse(await res.json());
    expect(body.status).toBe("awaiting_approval");
    expect(body.decision?.checks.find((c) => c.rule === "intent_match")?.code).toBe("intent_error");
  });

  it("a replay while the first is with Claude is 202, evaluating, decision null", async () => {
    const { key } = await makeAgent();
    const idem = randomUUID();
    let release: () => void = () => undefined;
    const held = new Promise<void>((resolve) => (release = resolve));
    let asked: () => void = () => undefined;
    const isAsked = new Promise<void>((resolve) => (asked = resolve));
    checker.gate = () => {
      asked();
      return held;
    };
    try {
      const first = post(key, card("2000"), idem);
      await isAsked;
      const replay = await post(key, card("2000"), idem);
      expect(replay.status).toBe(202);
      expect(replay.headers.get("retry-after")).toBe("1");
      const body = intentResponse.parse(await replay.json());
      expect(body.status).toBe("evaluating");
      expect(body.decision).toBeNull();
      const poll = intentResponse.parse(await (await get(key, body.id)).json());
      expect(poll.status).toBe("evaluating");
      release();
      expect((await first).status).toBe(201);
      expect(intentResponse.parse(await (await get(key, body.id)).json()).status).toBe("approved");
    } finally {
      checker.gate = () => Promise.resolve();
      release();
    }
  });

  it("an intent left evaluating is finished as review when read after 10 s", async () => {
    let now = Date.now() + 2 * DAY_MS;
    const slowClock: Clock = { now: () => instant(now) };
    const stuck = fakeChecker();
    stuck.gate = () => new Promise(() => undefined); // never answers: the request "died"
    const dying = createApp(buildDeps(pgliteDatabase(db), { clock: slowClock, checker: stuck }));
    const reader = createApp(buildDeps(pgliteDatabase(db), { clock: slowClock, checker }));
    const { key, agentId } = await makeAgent();
    void dying.request("/v1/intents", {
      method: "POST",
      headers: {
        authorization: `Bearer ${key}`,
        "content-type": "application/json",
        "idempotency-key": randomUUID(),
      },
      body: JSON.stringify(card("2000")),
    });
    while (stuck.calls === 0) await new Promise((r) => setTimeout(r, 5));
    const id = (
      await db.query<{ id: string }>(
        "select id from spend_intents where agent_id = $1 and status = 'evaluating'",
        [agentId],
      )
    ).rows[0]?.id as string;
    const read = async () =>
      intentResponse.parse(
        await (
          await reader.request(`/v1/intents/${id}`, { headers: { authorization: `Bearer ${key}` } })
        ).json(),
      );
    expect((await read()).status).toBe("evaluating");
    now += 10_001;
    const finished = await read();
    expect(finished.status).toBe("awaiting_approval");
    expect(finished.decision?.checks.find((c) => c.rule === "intent_match")?.code).toBe(
      "intent_timeout",
    );
    expect(
      await count("select count(*)::text as n from decisions where intent_id = $1", [id]),
    ).toBe(1);
  });

  it("Claude is told the purpose and the request, never a payee's account details", async () => {
    const { key } = await makeAgent({ mandate: "ngn-payouts" });
    const before = checker.questions.length;
    await post(key, {
      rail: "transfer",
      amount: { minor: "350000", currency: "NGN" },
      payeeId: a.payeeId,
      task: "Pay rider for order 4822",
      reason: "Delivered",
    });
    const q = checker.questions[before];
    expect(q?.purpose).toBe("Rider payouts");
    const payee = await db.query<{ account_number: string; verified_name: string }>(
      "select account_number, verified_name from payees where id = $1",
      [a.payeeId],
    );
    const text = JSON.stringify(q, (_k, v: unknown) => (typeof v === "bigint" ? String(v) : v));
    expect(text).not.toContain(payee.rows[0]?.account_number);
    expect(text).not.toContain(payee.rows[0]?.verified_name);
  });
});

describe("Reviewer findings (Unit 6)", () => {
  it.each([
    ["a NUL", "bad\u0000reason"],
    ["a lone surrogate", "bad\ud800reason"],
  ])("a checker reason with %s is review, not a 500 and a stuck intent", async (_n, reason) => {
    const { key, agentId } = await makeAgent();
    checker.answer = { result: "consistent", reason, model: "m", cached: false };
    try {
      const res = await post(key, card("2000"));
      expect(res.status).toBe(201);
      const body = intentResponse.parse(await res.json());
      expect(body.status).toBe("awaiting_approval");
      expect(body.decision?.checks.find((c) => c.rule === "intent_match")?.code).toBe(
        "intent_invalid",
      );
      expect(
        await count(
          "select count(*)::text as n from spend_intents where agent_id = $1 and status = 'evaluating'",
          [agentId],
        ),
      ).toBe(0);
    } finally {
      checker.answer = {
        result: "consistent",
        reason: "Fits the purpose.",
        model: "fake-model",
        cached: false,
      };
    }
  });

  it("an empty model name is review, and nothing is cached", async () => {
    const { key } = await makeAgent();
    checker.answer = { result: "consistent", reason: "Fine.", model: "", cached: false };
    try {
      const before = await count("select count(*)::text as n from intent_checks", []);
      const body = intentResponse.parse(
        await (
          await post(key, { ...card("2000"), task: "Unique task for the empty model" })
        ).json(),
      );
      expect(body.status).toBe("awaiting_approval");
      expect(await count("select count(*)::text as n from intent_checks", [])).toBe(before);
    } finally {
      checker.answer = {
        result: "consistent",
        reason: "Fits the purpose.",
        model: "fake-model",
        cached: false,
      };
    }
  });
});

describe("Unit 7: FX quote and lock (ADR 0008)", () => {
  const quotes = (intentId: string) =>
    db.query<{ rate_micro: string; sell_minor: string; locked: boolean; source: string }>(
      `select rate_micro::text, sell_minor::text, locked_at is not null as locked, source
       from fx_quotes where intent_id = $1 order by created_at`,
      [intentId],
    );

  it("an approved card carries its locked naira price, in the contract's shape", async () => {
    const { key } = await makeAgent();
    const body = intentResponse.parse(await (await post(key, card("2000"))).json());
    expect(body.status).toBe("approved");
    expect(body.fx).toMatchObject({
      rate: "1600.00000000",
      rateMicro: "160000000000",
      sell: { minor: "3200000", currency: "NGN" },
      buy: { minor: "2000", currency: "USD" },
      source: "mock",
    });
    // Locked when the decision was written (transaction 2, after Claude), and
    // a quote written then expires 60 s later.
    const lockedAt = Date.parse(body.fx?.lockedAt ?? "");
    expect(lockedAt).toBeGreaterThanOrEqual(Date.parse(body.createdAt));
    expect(Date.parse(body.fx?.expiresAt ?? "")).toBe(lockedAt + 60_000);
    expect((await quotes(body.id)).rows).toEqual([
      { rate_micro: "160000000000", sell_minor: "3200000", locked: true, source: "mock" },
    ]);
  });

  it("a card for a person to approve has an unlocked quote; a replay and a GET show the same", async () => {
    const { key } = await makeAgent();
    const idem = randomUUID();
    const first = await post(key, card("12000"), idem);
    const text = await first.text();
    const body = intentResponse.parse(JSON.parse(text));
    expect(body.status).toBe("awaiting_approval");
    expect(body.fx).toMatchObject({ sell: { minor: "19200000" }, lockedAt: null });
    const replay = await post(key, card("12000"), idem);
    expect(await replay.text()).toBe(text);
    const read = intentResponse.parse(await (await get(key, body.id)).json());
    expect(read.fx).toEqual(body.fx);
  });

  it("a blocked card and a naira transfer have no quote", async () => {
    const { key } = await makeAgent();
    const blocked = intentResponse.parse(
      await (await post(key, card("2000", "shady.example"))).json(),
    );
    expect(blocked.status).toBe("blocked");
    expect(blocked.fx).toBeNull();
    expect((await quotes(blocked.id)).rows).toHaveLength(0);

    const payouts = await makeAgent({ mandate: "ngn-payouts" });
    const transfer = intentResponse.parse(
      await (
        await post(payouts.key, {
          rail: "transfer",
          amount: { minor: "350000", currency: "NGN" },
          payeeId: a.payeeId,
          task: "Pay rider for order 4821",
          reason: "Delivered",
        })
      ).json(),
    );
    expect(transfer.fx).toBeNull();
    expect(transfer.decision?.checks.at(-1)).toMatchObject({
      rule: "fx_rate",
      outcome: "pass",
      details: { needed: false },
    });
  });
});

describe("the API key's limits (ADR 0018, 4.1) and the request log (section 5)", () => {
  const prefixOf = (key: string) => `ase_${key.slice(7, 19)}`;
  /** A second key for the agent, with limits (a key's limits never change). */
  async function limitedKey(
    agentId: string,
    limits: { perDay?: number; perMinute?: number },
  ): Promise<string> {
    const twelve = randomAlnum(12);
    const key = `ase_sk_${twelve}_${randomAlnum(32)}`;
    await db.query(
      `insert into api_keys (workspace_id, agent_id, key_prefix, key_hash, environment, scopes,
         limit_per_day_minor, limit_requests_per_minute)
       values ($1, $2, $3, $4, 'sandbox', '{payments:create,receipts:read}', $5, $6)`,
      [
        a.workspaceId,
        agentId,
        `ase_${twelve}`,
        createHash("sha256").update(key).digest("hex"),
        limits.perDay ?? null,
        limits.perMinute ?? null,
      ],
    );
    return key;
  }
  const transfer = (minor: string) => ({
    rail: "transfer",
    amount: { minor, currency: "NGN" },
    payeeId: a.payeeId,
    task: "Pay rider for order 5001",
    reason: "Delivered",
  });

  it("records which key asked for a payment", async () => {
    const { key } = await makeAgent();
    const res = await post(key, card("2000"));
    expect(res.status).toBe(201);
    const id = intentResponse.parse(await res.json()).id;
    const row = await db.query<{ prefix: string }>(
      `select k.key_prefix as prefix from spend_intents i join api_keys k on k.id = i.api_key_id
       where i.id = $1`,
      [id],
    );
    expect(row.rows[0]?.prefix).toBe(prefixOf(key));
  });

  it("refuses a payment that takes today's total above the key's daily limit", async () => {
    const { agentId } = await makeAgent({ mandate: "ngn-payouts" });
    const key = await limitedKey(agentId, { perDay: 150000 });
    expect((await post(key, transfer("100000"))).status).toBe(201);
    const refused = await post(key, transfer("60000"));
    expect(refused.status).toBe(422);
    const body = errorResponse.parse(await refused.json());
    expect(body.error.code).toBe("key_limit_exceeded");
    expect(body.error.details).toMatchObject({ window: "day" });
    expect((await post(key, transfer("50000"))).status).toBe(201);
    expect(await intentsFor(agentId)).toBe(2);
  });

  it("answers 429 with Retry-After above the key's requests a minute", async () => {
    const { agentId } = await makeAgent();
    const key = await limitedKey(agentId, { perMinute: 2 });
    const statuses: number[] = [];
    let retryAfter: string | null = null;
    // Five requests can span at most two minutes, so one minute sees three.
    for (let i = 0; i < 5; i++) {
      const res = await app.request("/v1/budget", { headers: { authorization: `Bearer ${key}` } });
      statuses.push(res.status);
      if (res.status === 429) {
        retryAfter = res.headers.get("retry-after");
        expect(await errorCode(res)).toBe("rate_limited");
      }
    }
    expect(statuses).toContain(429);
    expect(Number(retryAfter)).toBeGreaterThanOrEqual(1);
    expect(Number(retryAfter)).toBeLessThanOrEqual(60);
  });

  it("logs each request with who asked, the path, the status and the error code", async () => {
    const { key } = await makeAgent();
    const ok = await app.request("/v1/budget?x=secret", {
      headers: { authorization: `Bearer ${key}` },
    });
    expect(ok.status).toBe(200);
    const anon = await app.request("/v1/budget");
    expect(anon.status).toBe(401);
    const rows = await db.query<{
      caller: string;
      workspace_id: string | null;
      method: string;
      path: string;
      status: number;
      error_code: string | null;
    }>(
      `select caller, workspace_id, method, path, status, error_code from api_requests
       where caller in ($1, 'anonymous') and path = '/v1/budget' order by id`,
      [prefixOf(key)],
    );
    const mine = rows.rows.find((r) => r.caller === prefixOf(key));
    expect(mine).toMatchObject({
      workspace_id: a.workspaceId,
      method: "GET",
      path: "/v1/budget",
      status: 200,
      error_code: null,
    });
    const theirs = rows.rows.find((r) => r.caller === "anonymous");
    expect(theirs).toMatchObject({ workspace_id: null, status: 401 });
    expect(theirs?.error_code).toMatch(/^[a-z_]+$/);
  });
});
