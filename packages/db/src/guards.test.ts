/**
 * Append-only and "only these columns change" rules (ADR 0005, section 2.5),
 * the ledger's zero-sum check, the spend intent lifecycle and cooling-off.
 * Run as the database owner: triggers must hold even without RLS or grants.
 */
import type { PGlite } from "@electric-sql/pglite";
import { randomUUID } from "node:crypto";
import { beforeAll, describe, expect, it } from "vitest";
import { freshDatabase } from "./test-support/pglite";
import { seedWorkspace, type SeededWorkspace } from "./test-support/seed";

let db: PGlite;
let a: SeededWorkspace;
let b: SeededWorkspace;

beforeAll(async () => {
  db = await freshDatabase();
  a = await seedWorkspace(db, "Workspace A");
  b = await seedWorkspace(db, "Workspace B");
});

/** Run statements in a transaction that is always rolled back; return the error or null. */
async function attempt(sql: string, params: unknown[] = []): Promise<string | null> {
  const rollback = new Error("rollback");
  try {
    await db.transaction(async (tx) => {
      await tx.query(sql, params);
      // Deferred constraints run at commit; force them now so we can roll back.
      await tx.exec("set constraints all immediate");
      throw rollback;
    });
  } catch (error) {
    return error === rollback ? null : (error as Error).message;
  }
  return null;
}

describe("append-only tables refuse every update and delete", () => {
  const tables = [
    "ledger_entries",
    "ledger_accounts",
    "decisions",
    "card_authorisations",
    "receipts",
    "intent_checks",
  ];
  it.each(tables)("%s", async (table) => {
    expect(
      await attempt(
        `update ${table} set created_at = now()`.replace(
          "created_at",
          table === "decisions" || table === "card_authorisations" ? "decided_at" : "created_at",
        ),
      ),
    ).toMatch(/append-only/);
    expect(await attempt(`delete from ${table}`)).toMatch(/append-only/);
  });
});

describe("tables where only some columns change", () => {
  const cases: Array<[string, string, string]> = [
    ["agents: status may change", "update agents set status = 'paused' where not is_desk", ""],
    [
      "agents: the payments desk does not change",
      "update agents set status = 'paused' where is_desk",
      "the payments desk does not change",
    ],
    [
      "agents: the created time may not (the key may, since 0019)",
      "update agents set created_at = created_at - interval '1 day'",
      "only name, status, api_key_hash",
    ],
    ["cards: status may change", "update cards set status = 'closed'", ""],
    [
      "cards: the limit may not",
      "update cards set limit_minor = 999999",
      "only status, expires_at",
    ],
    ["cards: never deleted", "delete from cards", "DELETE on cards"],
    ["outbox: status may change", "update outbox set status = 'done', attempts = 1", ""],
    ["outbox: the payload may not", "update outbox set payload = '{\"x\":1}'", "only status"],
    ["mandates: may be revoked", "update mandates set revoked_at = now() + interval '1 hour'", ""],
    [
      "mandates: never edited",
      "update mandates set budget_minor = budget_minor + 1",
      "new version",
    ],
    ["mandates: never deleted", "delete from mandates", "new version"],
    [
      "spend intents: immutable once submitted",
      "update spend_intents set amount_minor = 1",
      "immutable",
    ],
    ["fx quotes: locked once", "update fx_quotes set locked_at = now()", ""],
    [
      "fx quotes: the rate never changes",
      "update fx_quotes set rate_micro = 1",
      "only changes once",
    ],
  ];
  it.each(cases)("%s", async (_name, sql, error) => {
    const result = await attempt(sql);
    if (error === "") expect(result).toBeNull();
    else expect(result).toContain(error);
  });

  it("a revoked mandate stays revoked, and a locked quote stays locked", async () => {
    await db.query("update mandates set revoked_at = now() + interval '1 hour' where id = $1", [
      b.usdMandateId,
    ]);
    expect(
      await attempt("update mandates set revoked_at = null where id = $1", [b.usdMandateId]),
    ).toMatch(/stays revoked/);
    await db.query("update fx_quotes set locked_at = now() where id = $1", [b.fxQuoteId]);
    expect(
      await attempt("update fx_quotes set locked_at = now() where id = $1", [b.fxQuoteId]),
    ).toMatch(/only changes once/);
  });
});

describe("payees", () => {
  it("are never edited: new bank details mean a new payee", async () => {
    expect(
      await attempt("update payees set account_number = '9999999999' where id = $1", [a.payeeId]),
    ).toMatch(/never edited/);
    expect(await attempt("delete from payees")).toMatch(/disable the payee/);
  });

  it.each([
    ["cooling_off", "active", null],
    ["cooling_off", "disabled", null],
    ["active", "disabled", null],
    ["active", "cooling_off", "cannot go from active to cooling_off"],
    ["disabled", "active", "cannot go from disabled to active"],
  ] as const)("status %s -> %s", async (from, to, error) => {
    const result = await db
      .transaction(async (tx) => {
        // The owner bypasses the guard's status rule only through the guard itself,
        // so reach "from" with allowed moves.
        if (from !== "cooling_off") {
          await tx.query("update payees set status = 'active' where id = $1", [a.payeeId]);
        }
        if (from === "disabled") {
          await tx.query("update payees set status = 'disabled' where id = $1", [a.payeeId]);
        }
        await tx.query("update payees set status = $1 where id = $2", [to, a.payeeId]);
        throw new Error("rollback");
      })
      .catch((e: Error) => (e.message === "rollback" ? null : e.message));
    if (error === null) expect(result).toBeNull();
    else expect(result).toContain(error);
  });

  it("start cooling off for the workspace's period, whatever the insert claims", async () => {
    const id = randomUUID();
    const row = await db
      .transaction(async (tx) => {
        await tx.query(
          `insert into payees (id, workspace_id, kind, label, biller_id, customer_ref, added_by,
           status, active_from, created_at)
         values ($1, $2, 'biller', 'Meter', 'ikedc', '4501', $3, 'active', now() - interval '1 day',
           now() - interval '2 days')`,
          [id, a.workspaceId, a.ownerId],
        );
        const r = await tx.query<{ status: string; minutes: number }>(
          `select status, (extract(epoch from active_from - created_at) / 60)::int as minutes
         from payees where id = $1`,
          [id],
        );
        throw Object.assign(new Error("rollback"), { row: r.rows[0] });
      })
      .catch((e: Error & { row?: unknown }) => e.row);
    expect(row).toEqual({ status: "cooling_off", minutes: 1440 });
  });

  it("only one live payee per bank account", async () => {
    const err = await attempt(
      `insert into payees (workspace_id, kind, label, bank_code, account_number, verified_name, added_by)
       select workspace_id, kind, 'Again', bank_code, account_number, verified_name, added_by
       from payees where id = $1`,
      [a.payeeId],
    );
    expect(err).toMatch(/payees_live_account_idx/);
  });
});

describe("the ledger", () => {
  const entries = (txn: string, rows: Array<[string, number]>) =>
    rows
      .map(([acct, amt]) => `('${a.workspaceId}', '${txn}', '${acct}', ${amt}, 'NGN')`)
      .join(", ");

  it("accepts a transaction that sums to zero", async () => {
    const txn = randomUUID();
    expect(
      await attempt(
        `insert into ledger_entries (workspace_id, txn_id, account_id, amount_minor, currency)
         values ${entries(txn, [
           [a.walletId, -100],
           [a.holdId, 100],
         ])}`,
      ),
    ).toBeNull();
  });

  it("refuses one that does not, at commit", async () => {
    const txn = randomUUID();
    expect(
      await attempt(
        `insert into ledger_entries (workspace_id, txn_id, account_id, amount_minor, currency)
         values ${entries(txn, [
           [a.walletId, -100],
           [a.holdId, 99],
         ])}`,
      ),
    ).toMatch(/does not sum to zero/);
  });

  it("refuses a line on another workspace's account", async () => {
    const err = await attempt(
      `insert into ledger_entries (workspace_id, txn_id, account_id, amount_minor, currency)
       values ($1, $2, $3, 100, 'NGN')`,
      [a.workspaceId, randomUUID(), b.walletId],
    );
    expect(err).toMatch(/foreign key/);
  });

  it("refuses a line in a currency the account does not hold", async () => {
    const err = await attempt(
      `insert into ledger_entries (workspace_id, txn_id, account_id, amount_minor, currency)
       values ($1, $2, $3, 100, 'USD')`,
      [a.workspaceId, randomUUID(), a.walletId],
    );
    expect(err).toMatch(/foreign key/);
  });

  it("refuses one transaction spread across two workspaces", async () => {
    const txn = randomUUID();
    const err = await attempt(
      `insert into ledger_entries (workspace_id, txn_id, account_id, amount_minor, currency)
       values ($1, $3, $2, -100, 'NGN'), ($4, $3, $5, 100, 'NGN')`,
      [a.workspaceId, a.walletId, txn, b.workspaceId, b.holdId],
    );
    expect(err).toMatch(/spans workspaces/);
  });
});

describe("the spend intent lifecycle", () => {
  /** Walk an intent through statuses; returns the first error or null. */
  async function walk(path: string[]): Promise<string | null> {
    const rollback = new Error("rollback");
    try {
      await db.transaction(async (tx) => {
        for (const status of path) {
          await tx.query("update spend_intents set status = $1 where id = $2", [
            status,
            a.transferIntentId,
          ]);
        }
        throw rollback;
      });
    } catch (error) {
      return error === rollback ? null : (error as Error).message;
    }
    return null;
  }

  it.each([
    ["transfer settles", ["evaluating", "approved", "funding", "sending", "settled"]],
    [
      "transfer outcome unknown, then confirmed",
      ["evaluating", "approved", "funding", "sending", "confirming", "settled"],
    ],
    [
      "still unknown, an owner decides",
      ["evaluating", "approved", "funding", "sending", "confirming", "needs_attention", "failed"],
    ],
    ["held for a person, then approved", ["evaluating", "awaiting_approval", "approved"]],
    ["held for a person, then expired", ["evaluating", "awaiting_approval", "expired"]],
    ["card issued, then voided", ["evaluating", "approved", "funding", "card_issued", "voided"]],
  ])("allows: %s", async (_name, path) => {
    expect(await walk(path)).toBeNull();
  });

  it.each([
    ["skipping evaluation", ["approved"], "submitted to approved"],
    ["un-blocking", ["evaluating", "blocked", "approved"], "blocked to approved"],
    [
      "settling twice",
      ["evaluating", "approved", "funding", "sending", "settled", "failed"],
      "settled to failed",
    ],
    [
      "retrying after an unknown outcome",
      ["evaluating", "approved", "funding", "sending", "confirming", "sending"],
      "confirming to sending",
    ],
    [
      "approving a rejection",
      ["evaluating", "awaiting_approval", "rejected", "approved"],
      "rejected to approved",
    ],
  ])("refuses: %s", async (_name, path, error) => {
    expect(await walk(path)).toContain(error);
  });
});

describe("rail attempts", () => {
  it("an unknown outcome is resolved once, then final", async () => {
    const result = await db
      .transaction(async (tx) => {
        await tx.query(
          "update rail_attempts set status = 'succeeded', provider_ref = 'MNFY-1' where id = $1",
          [a.attemptId],
        );
        await tx.query("update rail_attempts set status = 'failed' where id = $1", [a.attemptId]);
        throw new Error("rollback");
      })
      .catch((e: Error) => e.message);
    expect(result).toMatch(/succeeded rail attempt is final/);
  });

  it("never changes which provider or attempt it was", async () => {
    expect(
      await attempt("update rail_attempts set provider_id = 'other' where id = $1", [a.attemptId]),
    ).toMatch(/only the outcome may change/);
  });
});

describe("mandate versions (one active mandate per agent)", () => {
  const insert = (version: number, activeFrom: string) =>
    attempt(
      `insert into mandates (workspace_id, agent_id, version, purpose, currency, period,
         budget_minor, single_cap_minor, approval_threshold_minor, payee_rules,
         max_requests_per_hour, active_from)
       values ($1, $2, $3, 'Rider payouts', 'NGN', 'week', 20000000, 500000, 400000,
         '{"transfer": {"payeeIds": [], "tags": ["riders"]}}', 60, $4)`,
      [a.workspaceId, a.agentId, version, activeFrom],
    );

  it("accepts the next version", async () => {
    expect(await insert(3, "2999-01-01T00:00:00Z")).toBeNull();
  });

  it.each([
    [5, "2999-01-01T00:00:00Z", /must be 3, got 5/],
    [2, "2999-01-01T00:00:00Z", /must be 3, got 2/],
    [3, "2000-01-01T00:00:00Z", /cannot start before/],
  ] as const)("refuses version %i starting %s", async (version, activeFrom, error) => {
    expect(await insert(version, activeFrom)).toMatch(error);
  });

  // 0039: the start time is compared inside one currency only.
  it("lets a naira version start now beside a dollar version scheduled for later", async () => {
    const add = (currency: "NGN" | "USD", activeFrom: string) =>
      currency === "USD"
        ? `insert into mandates (workspace_id, agent_id, version, purpose, currency, period,
             budget_minor, single_cap_minor, approval_threshold_minor, payee_rules,
             max_requests_per_hour, active_from)
           select $1, $2, max(version) + 1, 'Cloud and AI tools', 'USD', 'month', 50000, 10000,
             5000, '{"card": {"mode": "allow", "merchants": ["openai.com"]}}', 30,
             '${activeFrom}'
           from mandates where agent_id = $2`
        : `insert into mandates (workspace_id, agent_id, version, purpose, currency, period,
             budget_minor, single_cap_minor, approval_threshold_minor, payee_rules,
             max_requests_per_hour, active_from)
           select $1, $2, max(version) + 1, 'Rider payouts', 'NGN', 'week', 10000000, 250000,
             200000, '{"transfer": {"payeeIds": [], "tags": ["riders"]}}', 60, '${activeFrom}'
           from mandates where agent_id = $2`;
    const ids = [a.workspaceId, a.agentId];
    const rollback = new Error("rollback");
    let earlier: string | null = null;
    await db
      .transaction(async (tx) => {
        await tx.query(add("USD", "2999-06-01T00:00:00Z"), ids);
        // Before 0039 this was refused: it starts before the dollar version.
        await tx.query(add("NGN", "2999-01-02T00:00:00Z"), ids);
        // Inside one currency the rule stands.
        await tx.query("savepoint s");
        earlier = await tx
          .query(add("NGN", "2999-01-01T12:00:00Z"), ids)
          .then(() => null)
          .catch((error: Error) => error.message);
        throw rollback;
      })
      .catch((error: unknown) => {
        if (error !== rollback) throw error;
      });
    expect(earlier).toMatch(/cannot start before/);
  });

  it("refuses a first mandate that is not version 1", async () => {
    const agent = randomUUID();
    const result = await attempt(
      `with new_agent as (
         insert into agents (id, workspace_id, name, api_key_hash, key_prefix)
         values ($2, $1, 'Second agent', repeat('b', 64), 'ase_second')
         returning id
       )
       insert into mandates (workspace_id, agent_id, version, purpose, currency, period,
         budget_minor, single_cap_minor, approval_threshold_minor, payee_rules,
         max_requests_per_hour, active_from)
       select $1, id, 2, 'Ads', 'USD', 'month', 50000, 10000, 5000,
         '{"card": {"mode": "allow", "merchants": ["meta.com"]}}', 10, now()
       from new_agent`,
      [a.workspaceId, agent],
    );
    expect(result).toMatch(/must be version 1/);
  });
});
