/**
 * Migration 0013 (ADR 0009, section 2.9): what the database refuses so a
 * worker's mistake cannot pay twice, and the worker's cross-workspace
 * functions.
 */
import type { PGlite, Transaction } from "@electric-sql/pglite";
import { randomUUID } from "node:crypto";
import { beforeAll, describe, expect, it } from "vitest";
import { as, freshDatabase, type Actor } from "./test-support/pglite";
import { seedWorkspace, type SeededWorkspace } from "./test-support/seed";

let db: PGlite;
let a: SeededWorkspace;
let b: SeededWorkspace;

beforeAll(async () => {
  db = await freshDatabase();
  a = await seedWorkspace(db, "Workspace A");
  b = await seedWorkspace(db, "Workspace B");
});

const app = (ws: SeededWorkspace = a): Actor => ({ kind: "app", workspaceId: ws.workspaceId });

/** Runs `fn` as the actor and rolls back; returns the error message or null. */
async function attempt(actor: Actor, fn: (tx: Transaction) => Promise<unknown>) {
  const rollback = new Error("rollback");
  try {
    await as(db, actor, async (tx) => {
      await fn(tx);
      throw rollback;
    });
  } catch (error) {
    if (error === rollback) return null;
    return (error as Error).message;
  }
  return null;
}

/** A new NGN transfer intent in workspace `ws`, walked to `status`. */
async function transferIntent(tx: Transaction, ws: SeededWorkspace, path: string[]) {
  const id = randomUUID();
  await tx.query(
    `insert into spend_intents (id, workspace_id, agent_id, mandate_id, idempotency_key,
       request_hash, rail, amount_minor, currency, payee_id, task, reason)
     values ($1, $2, $3, $4, $5, $6, 'transfer', 100000, 'NGN', $7, 'Pay rider', 'Delivered')`,
    [id, ws.workspaceId, ws.agentId, ws.ngnMandateId, `k-${id}`, "f".repeat(64), ws.payeeId],
  );
  for (const status of path) {
    await tx.query("update spend_intents set status = $1 where id = $2", [status, id]);
  }
  return id;
}

async function cardIntent(tx: Transaction, ws: SeededWorkspace, path: string[]) {
  const id = randomUUID();
  await tx.query(
    `insert into spend_intents (id, workspace_id, agent_id, mandate_id, idempotency_key,
       request_hash, rail, amount_minor, currency, merchant, task, reason)
     values ($1, $2, $3, $4, $5, $6, 'card', 2000, 'USD', 'openai.com', 'Credits', 'Top up')`,
    [id, ws.workspaceId, ws.agentId, ws.usdMandateId, `k-${id}`, "f".repeat(64)],
  );
  for (const status of path) {
    await tx.query("update spend_intents set status = $1 where id = $2", [status, id]);
  }
  return id;
}

const PAYING = ["evaluating", "approved", "funding"];

async function addAttempt(
  tx: Transaction,
  ws: SeededWorkspace,
  intentId: string,
  n: number,
  rail: string,
  status = "unknown",
) {
  await tx.query(
    `insert into rail_attempts (workspace_id, intent_id, rail, provider_id, attempt_no,
       idempotency_key, status)
     values ($1, $2, $3, 'mock', $4, $5, $6)`,
    [ws.workspaceId, intentId, rail, n, `${intentId}:${n}`, status],
  );
}

describe("ledger accounts", () => {
  it("accept the external kind, and only one account per kind and currency", async () => {
    expect(
      await attempt(app(), (tx) =>
        tx.query(
          `insert into ledger_accounts (workspace_id, kind, currency) values ($1, 'external', 'NGN')`,
          [a.workspaceId],
        ),
      ),
    ).toBeNull();
    expect(
      await attempt(app(), (tx) =>
        tx.query(
          `insert into ledger_accounts (workspace_id, kind, currency) values ($1, 'wallet', 'NGN')`,
          [a.workspaceId],
        ),
      ),
    ).toMatch(/ledger_accounts_one_per_kind_idx/);
    expect(
      await attempt(app(), (tx) =>
        tx.query(
          `insert into ledger_accounts (workspace_id, kind, currency) values ($1, 'suspense', 'NGN')`,
          [a.workspaceId],
        ),
      ),
    ).toMatch(/ledger_accounts_kind_check/);
  });
});

describe("rail attempts", () => {
  it("refuse a second transfer attempt while the first is unknown", async () => {
    expect(
      await attempt(app(), async (tx) => {
        const id = await transferIntent(tx, a, [...PAYING, "sending"]);
        await addAttempt(tx, a, id, 1, "transfer");
        await addAttempt(tx, a, id, 2, "transfer");
      }),
    ).toMatch(/asked about, never sent again/);
  });

  it("allow the next transfer attempt only after a certain failure", async () => {
    expect(
      await attempt(app(), async (tx) => {
        const id = await transferIntent(tx, a, [...PAYING, "sending"]);
        await addAttempt(tx, a, id, 1, "transfer");
        await tx.query(
          "update rail_attempts set status = 'failed' where intent_id = $1 and attempt_no = 1",
          [id],
        );
        await addAttempt(tx, a, id, 2, "transfer");
      }),
    ).toBeNull();
  });

  it("let a card fail over past an unknown attempt", async () => {
    expect(
      await attempt(app(), async (tx) => {
        const id = await cardIntent(tx, a, PAYING);
        await addAttempt(tx, a, id, 1, "card");
        await addAttempt(tx, a, id, 2, "card");
      }),
    ).toBeNull();
  });

  it("refuse any attempt after one succeeded, and a second success", async () => {
    expect(
      await attempt(app(), async (tx) => {
        const id = await cardIntent(tx, a, PAYING);
        await addAttempt(tx, a, id, 1, "card", "succeeded");
        await addAttempt(tx, a, id, 2, "card");
      }),
    ).toMatch(/already has a successful attempt/);
    expect(
      await attempt(app(), async (tx) => {
        const id = await cardIntent(tx, a, PAYING);
        await addAttempt(tx, a, id, 1, "card");
        await addAttempt(tx, a, id, 2, "card");
        await tx.query("update rail_attempts set status = 'succeeded' where intent_id = $1", [id]);
      }),
    ).toMatch(/rail_attempts_one_succeeded_idx/);
  });

  it("refuse the wrong rail, and an intent that is not being paid", async () => {
    expect(
      await attempt(app(), async (tx) => {
        const id = await cardIntent(tx, a, PAYING);
        await addAttempt(tx, a, id, 1, "transfer");
      }),
    ).toMatch(/a transfer attempt for a card intent/);
    expect(
      await attempt(app(), async (tx) => {
        const id = await cardIntent(tx, a, ["evaluating", "approved"]);
        await addAttempt(tx, a, id, 1, "card");
      }),
    ).toMatch(/no rail attempt while the intent is approved/);
  });
});

describe("cards", () => {
  it("stay closed once closed", async () => {
    expect(
      await attempt(app(), async (tx) => {
        await tx.query("update cards set status = 'closed' where id = $1", [a.cardId]);
        await tx.query("update cards set status = 'active' where id = $1", [a.cardId]);
      }),
    ).toMatch(/closed card stays closed/);
  });
});

describe("intent_failures", () => {
  it("is append-only and one per intent", async () => {
    expect(
      await attempt(app(), (tx) =>
        tx.query("update intent_failures set code = 'other' where intent_id = $1", [
          a.transferIntentId,
        ]),
      ),
    ).toMatch(/append-only|permission denied/);
    expect(
      await attempt(app(), (tx) =>
        tx.query(
          `insert into intent_failures (workspace_id, intent_id, code, message)
           values ($1, $2, 'job_dead', 'again')`,
          [a.workspaceId, a.transferIntentId],
        ),
      ),
    ).toMatch(/duplicate key/);
  });
});

describe("the outbox", () => {
  it("gets one execute_intent job the moment an intent is approved, on every path", async () => {
    expect(
      await attempt(app(), async (tx) => {
        const auto = await transferIntent(tx, a, ["evaluating", "approved"]);
        const person = await transferIntent(tx, a, ["evaluating", "awaiting_approval", "approved"]);
        const blocked = await transferIntent(tx, a, ["evaluating", "blocked"]);
        const rows = await tx.query<{ intent: string }>(
          `select payload ->> 'intent_id' as intent from outbox where kind = 'execute_intent'`,
        );
        const queued = rows.rows.map((r) => r.intent);
        expect(queued).toContain(auto);
        expect(queued).toContain(person);
        expect(queued).not.toContain(blocked);
        expect(queued.filter((q) => q === auto)).toHaveLength(1);
      }),
    ).toBeNull();
  });

  it("hands each due job to one claimer per lease, across workspaces", async () => {
    await as(db, app(a), (tx) => transferIntent(tx, a, ["evaluating", "approved"]), true);
    await as(db, app(b), (tx) => transferIntent(tx, b, ["evaluating", "approved"]), true);
    const claim = (now: string) =>
      as(
        db,
        { kind: "app", workspaceId: null },
        async (tx) => {
          const r = await tx.query<{ workspace_id: string; attempts: number }>(
            "select workspace_id, attempts from app.claim_jobs(100, 30000, $1::timestamptz)",
            [now],
          );
          return r.rows;
        },
        true,
      );
    const t0 = new Date(Date.now() + 1_000).toISOString();
    const first = await claim(t0);
    const workspaces = new Set(first.map((r) => r.workspace_id));
    expect(workspaces.has(a.workspaceId) && workspaces.has(b.workspaceId)).toBe(true);
    // Leased: the same instant claims nothing.
    expect(await claim(t0)).toEqual([]);
    // After the lease, the same jobs come back with one more attempt.
    const later = await claim(new Date(Date.now() + 32_000).toISOString());
    expect(later.length).toBe(first.length);
    expect(later.every((r) => r.attempts >= 2)).toBe(true);
  });
});

describe("breakers and statistics", () => {
  it("are reachable only through their functions", async () => {
    expect(await attempt(app(), (tx) => tx.query("select * from app.rail_breakers"))).toMatch(
      /permission denied/,
    );
    expect(
      await attempt({ kind: "anon" }, (tx) => tx.query("select app.breaker_lock('mock')")),
    ).toMatch(/permission denied/);
  });

  it("start closed, save a state and read it back", async () => {
    await as(db, app(), async (tx) => {
      const r = await tx.query<{ s: { kind: string } }>("select app.breaker_lock('mock-x') as s");
      expect(r.rows[0]?.s).toEqual({ kind: "closed", failures: [] });
      await tx.query(`select app.breaker_save('mock-x', '{"kind": "open", "until": 1}'::jsonb)`);
      const all = await tx.query<{ provider_id: string; state: { kind: string } }>(
        "select * from app.breaker_states(array['mock-x', 'nobody'])",
      );
      expect(all.rows).toEqual([{ provider_id: "mock-x", state: { kind: "open", until: 1 } }]);
    });
  });

  it("count each provider's latest attempts in every workspace, as numbers only", async () => {
    await as(
      db,
      app(a),
      async (tx) => {
        const id = await cardIntent(tx, a, PAYING);
        await tx.query(
          `insert into rail_attempts (workspace_id, intent_id, rail, provider_id, attempt_no,
           idempotency_key, status, latency_ms)
         values ($1, $2, 'card', 'stats-p', 1, 'x1', 'failed', 100),
                ($1, $2, 'card', 'stats-p', 2, 'x2', 'unknown', 4000)`,
          [a.workspaceId, id],
        );
      },
      true,
    );
    await as(
      db,
      app(b),
      async (tx) => {
        const id = await cardIntent(tx, b, PAYING);
        await tx.query(
          `insert into rail_attempts (workspace_id, intent_id, rail, provider_id, attempt_no,
           idempotency_key, status, latency_ms)
         values ($1, $2, 'card', 'stats-q', 1, 'q', 'unknown', 10)`,
          [b.workspaceId, id],
        );
      },
      true,
    );
    const rows = await as(db, app(a), async (tx) => {
      const r = await tx.query(
        "select * from app.provider_stats(array['stats-p', 'stats-q', 'none'], 50) order by 1",
      );
      return r.rows;
    });
    expect(rows).toEqual([
      { provider_id: "none", succeeded: 0, failed: 0, unknown: 0, p95_ms: null },
      { provider_id: "stats-p", succeeded: 0, failed: 1, unknown: 1, p95_ms: 4000 },
      // Workspace B's attempt counts, though A is asking: health is global.
      { provider_id: "stats-q", succeeded: 0, failed: 0, unknown: 1, p95_ms: 10 },
    ]);
  });
});
