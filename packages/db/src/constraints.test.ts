/**
 * Check constraints (ADR 0005, section 2.4): each row here breaks exactly one
 * rule and must be refused by the database itself.
 */
import type { PGlite } from "@electric-sql/pglite";
import { beforeAll, describe, expect, it } from "vitest";
import { freshDatabase } from "./test-support/pglite";
import { seedWorkspace, type SeededWorkspace } from "./test-support/seed";

let db: PGlite;
let s: SeededWorkspace;

beforeAll(async () => {
  db = await freshDatabase();
  s = await seedWorkspace(db, "Workspace A");
});

/** Ids are filled in at run time: tables are built before beforeAll runs. */
const fill = (sql: string) =>
  sql.replace(/\{(\w+)\}/g, (_m, key: string) => String(s[key as keyof SeededWorkspace]));

async function refused(template: string): Promise<string | null> {
  const sql = fill(template);
  const rollback = new Error("rollback");
  try {
    await db.transaction(async (tx) => {
      await tx.exec(sql);
      throw rollback;
    });
  } catch (error) {
    if (error === rollback) return null;
    const message = (error as Error).message;
    // A typo in a test must not pass as "refused".
    if (/syntax error|does not exist|invalid input syntax/.test(message)) throw error;
    return message;
  }
  return null;
}

/** A valid mandate insert, with one column swapped for a bad value. */
function mandate(over: Record<string, string>): string {
  const cols: Record<string, string> = {
    workspace_id: `'{workspaceId}'`,
    agent_id: `'{agentId}'`,
    version: "3",
    purpose: "'Cloud'",
    currency: "'USD'",
    period: "'month'",
    budget_minor: "1000",
    single_cap_minor: "500",
    approval_threshold_minor: "100",
    payee_rules: `'{"card": {"mode": "deny", "merchants": []}}'`,
    max_requests_per_hour: "10",
    active_from: "now()",
    ...over,
  };
  return `insert into mandates (${Object.keys(cols).join(", ")}) values (${Object.values(cols).join(", ")})`;
}

/** A valid card intent insert, with columns swapped. */
function intent(over: Record<string, string>): string {
  const cols: Record<string, string> = {
    workspace_id: `'{workspaceId}'`,
    agent_id: `'{agentId}'`,
    mandate_id: `'{usdMandateId}'`,
    idempotency_key: `'k-${Math.random()}'`,
    request_hash: `'${"e".repeat(64)}'`,
    rail: "'card'",
    amount_minor: "100",
    currency: "'USD'",
    merchant: "'openai.com'",
    task: "'t'",
    reason: "'r'",
    ...over,
  };
  return `insert into spend_intents (${Object.keys(cols).join(", ")}) values (${Object.values(cols).join(", ")})`;
}

it("the baseline rows are accepted", async () => {
  expect(await refused(mandate({}))).toBeNull();
  expect(await refused(intent({}))).toBeNull();
});

describe("mandates", () => {
  it.each([
    ["zero budget", { budget_minor: "0", single_cap_minor: "0", approval_threshold_minor: "0" }],
    ["cap above budget", { single_cap_minor: "1001" }],
    ["threshold above cap", { approval_threshold_minor: "501" }],
    ["negative threshold", { approval_threshold_minor: "-1" }],
    ["unknown currency", { currency: "'GBP'" }],
    ["unknown period", { period: "'year'" }],
    ["blank purpose", { purpose: "'   '" }],
    ["no rails", { payee_rules: "'{}'" }],
    ["an unknown rail", { payee_rules: `'{"wire": {}}'` }],
    [
      "a transfer rule in a dollar mandate",
      { payee_rules: `'{"transfer": {"payeeIds": [], "tags": ["x"]}}'` },
    ],
    ["a card rule in a naira mandate", { currency: "'NGN'" }],
    ["zero requests an hour", { max_requests_per_hour: "0" }],
    ["revoked before active", { revoked_at: "now() - interval '1 day'" }],
    ["another workspace's agent", { agent_id: "gen_random_uuid()" }],
  ])("refuses %s", async (_name, over) => {
    expect(await refused(mandate(over))).not.toBeNull();
  });
});

describe("spend intents", () => {
  it.each([
    ["zero amount", { amount_minor: "0" }],
    ["a card without a merchant", { merchant: "null" }],
    ["a card with a payee", { payee_id: `'{payeeId}'` }],
    ["a naira card", { currency: "'NGN'" }],
    ["a transfer without a payee", { rail: "'transfer'", currency: "'NGN'", merchant: "null" }],
    [
      "a transfer that names a merchant",
      { rail: "'transfer'", currency: "'NGN'", payee_id: `'{payeeId}'` },
    ],
    [
      "a dollar transfer",
      { rail: "'transfer'", currency: "'USD'", merchant: "null", payee_id: `'{payeeId}'` },
    ],
    [
      "a merchant-initiated transfer",
      {
        rail: "'transfer'",
        currency: "'NGN'",
        merchant: "null",
        payee_id: `'{payeeId}'`,
        origin: "'merchant_initiated'",
        mandate_id: `'{ngnMandateId}'`,
      },
    ],
    ["a malformed request hash", { request_hash: "'abc'" }],
    ["the same idempotency key twice", { idempotency_key: "'key-card'" }],
    ["an unknown status", { status: "'paid'" }],
  ])("refuses %s", async (_name, over) => {
    expect(await refused(intent(over))).not.toBeNull();
  });
});

describe("everything else", () => {
  it.each([
    [
      "a card number in last4",
      `insert into cards (workspace_id, intent_id, mandate_id, issuer_id, issuer_card_ref, last4,
         kind, merchant, limit_minor, expires_at)
       values ('{workspaceId}', '{cardIntentId}', '{usdMandateId}', 'mock', 'r2',
         '4242424242424242', 'single_use', 'openai.com', 100, now())`,
    ],
    [
      "a second live single-use card for one intent",
      `insert into cards (workspace_id, intent_id, mandate_id, issuer_id, issuer_card_ref, last4,
         kind, merchant, limit_minor, expires_at)
       values ('{workspaceId}', '{cardIntentId}', '{usdMandateId}', 'other', 'r3',
         '1111', 'single_use', 'openai.com', 100, now())`,
    ],
    [
      "a recurring card without a period cap",
      `insert into cards (workspace_id, intent_id, mandate_id, issuer_id, issuer_card_ref, last4,
         kind, merchant, limit_minor, expires_at)
       values ('{workspaceId}', '{cardIntentId}', '{usdMandateId}', 'mock', 'r4',
         '1111', 'recurring', 'openai.com', 100, now())`,
    ],
    [
      "a nine-digit account number",
      `insert into payees (workspace_id, kind, label, bank_code, account_number, verified_name, added_by)
       values ('{workspaceId}', 'bank_account', 'X', '058', '012345678', 'X', '{ownerId}')`,
    ],
    [
      "a bank payee without a verified name",
      `insert into payees (workspace_id, kind, label, bank_code, account_number, added_by)
       values ('{workspaceId}', 'bank_account', 'X', '058', '0123456780', '{ownerId}')`,
    ],
    [
      "a biller with bank details",
      `insert into payees (workspace_id, kind, label, biller_id, customer_ref, bank_code, added_by)
       values ('{workspaceId}', 'biller', 'X', 'ikedc', '4501', '058', '{ownerId}')`,
    ],
    [
      "a cooling-off period under an hour",
      `update workspaces set payee_cooling_off_minutes = 59 where id = '{workspaceId}'`,
    ],
    [
      "a second receipt with no previous hash",
      `insert into receipts (workspace_id, intent_id, seq, kind, canonical, hash, signature, key_id)
       values ('{workspaceId}', '{transferIntentId}', 2, 'receipt', '{}', '${"a".repeat(64)}',
         '${"A".repeat(86)}==', '0123456789abcdef')`,
    ],
    [
      "a receipt seq used twice",
      `insert into receipts (workspace_id, intent_id, seq, kind, canonical, hash, signature, key_id)
       values ('{workspaceId}', '{transferIntentId}', 1, 'receipt', '{}', '${"a".repeat(64)}',
         '${"A".repeat(86)}==', '0123456789abcdef')`,
    ],
    [
      "a zero ledger line",
      `insert into ledger_entries (workspace_id, txn_id, account_id, amount_minor, currency)
       values ('{workspaceId}', gen_random_uuid(), '{walletId}', 0, 'NGN')`,
    ],
    [
      "an agent key stored in plain text",
      `insert into agents (workspace_id, name, api_key_hash, key_prefix)
       values ('{workspaceId}', 'X', 'ase_live_secret', 'ase_xyz1')`,
    ],
    [
      "a decision by someone who is not a user id",
      `insert into decisions (workspace_id, intent_id, outcome, checks, decided_by)
       values ('{workspaceId}', '{cardIntentId}', 'approve', '[]', 'the boss')`,
    ],
    [
      "a dollar card authorisation in naira",
      `insert into card_authorisations (workspace_id, card_id, intent_id, amount_minor, currency, outcome)
       values ('{workspaceId}', '{cardId}', '{cardIntentId}', 100, 'NGN', 'approve')`,
    ],
  ])("refuses %s", async (_name, sql) => {
    expect(await refused(sql)).not.toBeNull();
  });
});

describe("intent_checks (migration 0010)", () => {
  const check = (over: Record<string, string>) => {
    const cols: Record<string, string> = {
      workspace_id: `'{workspaceId}'`,
      question_hash: `'${"d".repeat(64)}'`,
      verdict: "'consistent'",
      reason: "'Fits.'",
      model: "'claude-haiku-5-5'",
      ...over,
    };
    return `insert into intent_checks (${Object.keys(cols).join(", ")}) values (${Object.values(cols).join(", ")})`;
  };

  it("accepts a well-formed row", async () => {
    expect(await refused(check({}))).toBeNull();
  });

  it.each([
    ["a hash that is not 64 hex characters", { question_hash: "'abc'" }],
    ["a timeout as a verdict (never cached)", { verdict: "'timeout'" }],
    ["a reason over 200 characters", { reason: `'${"x".repeat(201)}'` }],
    ["an empty model", { model: "''" }],
  ])("refuses %s", async (_name, over) => {
    expect(await refused(check(over))).not.toBeNull();
  });
});

describe("fx_quotes (migration 0012)", () => {
  /** A valid quote for the seeded $50.00 card intent at N1,538.40, with columns swapped. */
  const quote = (over: Record<string, string>) => {
    const cols: Record<string, string> = {
      workspace_id: `'{workspaceId}'`,
      intent_id: `'{cardIntentId}'`,
      rate_micro: "153840000000",
      sell_minor: "7692000",
      buy_minor: "5000",
      expires_at: "now() + interval '60 seconds'",
      source: "'mock'",
      rate_as_of: "now()",
      ...over,
    };
    return `insert into fx_quotes (${Object.keys(cols).join(", ")}) values (${Object.values(cols).join(", ")})`;
  };

  it("accepts a well-formed quote, and one whose cost was rounded up", async () => {
    expect(await refused(quote({}))).toBeNull();
    // 5000 cents at 153840000001 is 7692000.00005 kobo: 7692001 after rounding up.
    expect(await refused(quote({ rate_micro: "153840000001", sell_minor: "7692001" }))).toBeNull();
  });

  it.each([
    ["a naira cost rounded down", { rate_micro: "153840000001", sell_minor: "7692000" }],
    ["a naira cost that does not match the rate", { sell_minor: "7000000" }],
    ["a quote that lives longer than 60 s", { expires_at: "now() + interval '61 seconds'" }],
    ["a rate dated after the quote", { rate_as_of: "now() + interval '1 second'" }],
    ["an empty source", { source: "''" }],
    ["a source with a space", { source: "'my feed'" }],
    ["a source over 64 characters", { source: `'${"x".repeat(65)}'` }],
    [
      "a quote for a transfer",
      { intent_id: "'{transferIntentId}'", buy_minor: "350000", sell_minor: "538440000" },
    ],
    ["a quote for a different amount", { buy_minor: "4000", sell_minor: "6153600" }],
  ])("refuses %s", async (_name, over) => {
    expect(await refused(quote(over))).not.toBeNull();
  });

  it("refuses a second locked quote for the same intent", async () => {
    const locked = quote({ locked_at: "now()" });
    expect(await refused(`${locked}; ${locked}`)).toMatch(/fx_quotes_one_locked_idx/);
    // Two unlocked quotes for one intent are fine (re-quoting, ADR 0008 2.7).
    expect(await refused(`${quote({})}; ${quote({})}`)).toBeNull();
  });
});
