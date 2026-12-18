/**
 * The Postgres stores on PGlite, as ase_app: the rules the memory store
 * copies must hold in the real SQL too. Then a chaos batch through them.
 */
import { MOCK_WEBHOOK_SECRET, signEvent, systemTimer } from "@ase/adapters";
import { freshDatabase } from "@ase/db/test-support";
import { CLOSED, instant, type MandateId, type PayeeId, type ProviderId } from "@ase/domain";
import type { PGlite } from "@electric-sql/pglite";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { verifyReceiptChain } from "@ase/application";
import { CHAOS_KEYS, chaos, chaosRun } from "./chaos";
import { postgresWorld } from "./postgres-world";
import { monnifyFromEnv, receiptKeyring, sha256Hex, workerDeps } from "./wiring";
import { appDatabase, ownerDatabase } from "./test-support/pglite";
import type { ChaosWorld, Run } from "./chaos";

let pg: PGlite;
let world: ChaosWorld;
let owner: ReturnType<typeof ownerDatabase>;
const now = () => instant(Date.now());

beforeAll(async () => {
  pg = await freshDatabase({ nightPayments: true });
  owner = ownerDatabase(pg);
  world = postgresWorld(owner, appDatabase(pg));
}, 60_000);

afterAll(async () => {
  await pg.close();
});

async function fresh(): Promise<Run> {
  return world.newRun(now());
}

describe("postgresExecutionStore", () => {
  it("approval wrote one execute job per intent, and claiming leases them", async () => {
    const run = await fresh();
    const due = instant(Date.now() + 1_000);
    const first = await world.store.claimJobs(100, 30_000, due);
    const mine = first.filter((j) => j.workspaceId === run.workspaceId);
    expect(mine.map((j) => j.kind).sort()).toEqual(["execute_intent", "execute_intent"]);
    expect(mine.every((j) => j.attempts === 1)).toBe(true);
    // Leased: a second worker at the same moment gets none of them.
    const second = await world.store.claimJobs(100, 30_000, due);
    expect(second.filter((j) => j.workspaceId === run.workspaceId)).toEqual([]);
    // After the lease, they come back.
    const later = await world.store.claimJobs(100, 30_000, instant(due + 31_000));
    expect(later.filter((j) => j.workspaceId === run.workspaceId)).toHaveLength(2);
    for (const j of [...mine]) {
      await world.store.inWorkspace(run.workspaceId, (tx) => tx.finishJob(j.id, "done"));
    }
  });

  it("reads a card intent with its locked quote, and only inside its own workspace", async () => {
    const a = await fresh();
    const b = await fresh();
    const intent = await world.store.inWorkspace(a.workspaceId, (tx) =>
      tx.lockIntent(a.cardIntentId),
    );
    expect(intent?.status).toBe("approved");
    expect(intent?.lockedQuote?.sell.minor).toBe(a.cardNaira);
    const other = await world.store.inWorkspace(a.workspaceId, (tx) =>
      tx.lockIntent(b.cardIntentId),
    );
    expect(other).toBeNull();
  });

  it("posts balanced entries, creates accounts on first use, and refuses unbalanced ones", async () => {
    const run = await fresh();
    await world.store.inWorkspace(run.workspaceId, async (tx) => {
      expect(await tx.balance("wallet", "NGN")).toBe(run.topUp);
      expect(await tx.balance("hold", "NGN")).toBe(0n);
    });
    const { Money } = await import("@ase/domain");
    await world.store.inWorkspace(run.workspaceId, (tx) =>
      tx.post([
        { kind: "wallet", amount: Money.of(-100n, "NGN") },
        { kind: "hold", amount: Money.of(100n, "NGN") },
      ]),
    );
    await world.store.inWorkspace(run.workspaceId, async (tx) => {
      expect(await tx.balance("hold", "NGN")).toBe(100n);
    });
    await expect(
      world.store.inWorkspace(run.workspaceId, (tx) =>
        tx.post([
          { kind: "wallet", amount: Money.of(-100n, "NGN") },
          { kind: "hold", amount: Money.of(99n, "NGN") },
        ]),
      ),
    ).rejects.toThrow();
  });

  it("keeps one live card per intent, and refuses the same issuer reference twice", async () => {
    const run = await fresh();
    const mandate = (
      await owner.query<{ mandate_id: string }>(
        "select mandate_id from spend_intents where id = $1",
        [run.cardIntentId],
      )
    )[0]?.mandate_id as MandateId;
    const card = (ref: string, status: "active" | "closed") => ({
      intentId: run.cardIntentId,
      mandateId: mandate,
      issuerId: "mock-issuer-a" as ProviderId,
      cardRef: ref,
      last4: "4242",
      kind: "single_use" as const,
      merchant: "openai.com",
      limitMinor: 5_000n,
      status,
      expiresAt: instant(Date.now() + 1_800_000),
    });
    const ref = `ref-${run.workspaceId}`;
    await world.store.inWorkspace(run.workspaceId, async (tx) => {
      expect(await tx.insertCard(card(ref, "active"))).toBe(true);
      expect(await tx.insertCard(card(`${ref}-2`, "active"))).toBe(false);
      expect(await tx.insertCard(card(`${ref}-3`, "closed"))).toBe(true);
      expect((await tx.liveCard(run.cardIntentId))?.cardRef).toBe(ref);
    });
    await expect(
      world.store.inWorkspace(run.workspaceId, (tx) => tx.insertCard(card(ref, "closed"))),
    ).rejects.toThrow();
  });

  it("refuses a second transfer attempt while the first is unknown", async () => {
    const run = await fresh();
    const id = run.transferIntentId;
    await world.store.inWorkspace(run.workspaceId, async (tx) => {
      await tx.setStatus(id, "approved", "funding");
      await tx.setStatus(id, "funding", "sending");
      await tx.insertAttempt(id, "transfer", "mock-transfer-a" as ProviderId, 1, `${id}:1`, now());
    });
    await expect(
      world.store.inWorkspace(run.workspaceId, (tx) =>
        tx.insertAttempt(id, "transfer", "mock-transfer-b" as ProviderId, 2, `${id}:2`, now()),
      ),
    ).rejects.toThrow(/never sent again/);
    await world.store.inWorkspace(run.workspaceId, async (tx) => {
      expect(await tx.resolveAttempt(id, 1, "failed", null, "declined", 12)).toBe(true);
      expect(await tx.resolveAttempt(id, 1, "succeeded", "x", null, 12)).toBe(false);
    });
  });

  it("pays only a payee that is still active", async () => {
    const run = await fresh();
    const payee = (
      await owner.query<{ payee_id: string }>("select payee_id from spend_intents where id = $1", [
        run.transferIntentId,
      ])
    )[0]?.payee_id as PayeeId;
    const target = () => world.store.inWorkspace(run.workspaceId, (tx) => tx.payoutTarget(payee));
    expect(await target()).toEqual({
      kind: "bank_account",
      bankCode: "058",
      accountNumber: "0123456789",
      accountName: "EMEKA OKONKWO",
    });
    await owner.query("update payees set status = 'disabled' where id = $1", [payee]);
    expect(await target()).toBeNull();
  });

  it("counts a mandate as revoked when a later version in its currency is revoked", async () => {
    const run = await fresh();
    const [usd, ngn] = await owner.query<{ id: string; version: number }>(
      `select m.id, m.version from mandates m
       join agents a on a.id = m.agent_id and not a.is_desk
       where m.workspace_id = $1 order by m.version`,
      [run.workspaceId],
    );
    const revoked = (id: string) =>
      world.store.inWorkspace(run.workspaceId, (tx) => tx.mandateRevoked(id as MandateId));
    expect(await revoked(usd?.id ?? "")).toBe(false);
    // One rule set per currency: the naira rule set ending leaves the dollar one alone.
    await owner.query("update mandates set revoked_at = now() where id = $1", [ngn?.id]);
    expect(await revoked(usd?.id ?? "")).toBe(false);
    // A later dollar version, revoked, does end it.
    const later = (
      await owner.query<{ id: string }>(
        `insert into mandates (workspace_id, agent_id, version, purpose, currency, period,
           budget_minor, single_cap_minor, approval_threshold_minor, payee_rules,
           max_requests_per_hour, active_from)
         select workspace_id, agent_id, 3, purpose, currency, period, budget_minor,
           single_cap_minor, approval_threshold_minor, payee_rules, max_requests_per_hour, now()
         from mandates where id = $1 returning id`,
        [usd?.id],
      )
    )[0];
    expect(await revoked(usd?.id ?? "")).toBe(false);
    await owner.query("update mandates set revoked_at = now() where id = $1", [later?.id]);
    expect(await revoked(usd?.id ?? "")).toBe(true);
  });

  it("refuses an intent from another workspace at the failure log too", async () => {
    const a = await fresh();
    const b = await fresh();
    await expect(
      world.store.inWorkspace(a.workspaceId, (tx) =>
        tx.recordFailure(b.cardIntentId, "job_dead", "x"),
      ),
    ).rejects.toThrow();
  });
});

describe("postgresRailHealth", () => {
  it("stores a breaker and hands the single trial to one caller", async () => {
    const id = `breaker-${Date.now()}` as ProviderId;
    const t = Date.now();
    await world.health.updateBreaker(id, () => ({
      next: { kind: "open", until: instant(t - 1) },
      result: undefined,
    }));
    expect((await world.health.breakers([id])).get(id)).toEqual({ kind: "open", until: t - 1 });
    const { requestCall } = await import("@ase/domain");
    const ask = () =>
      world.health.updateBreaker(id, (s) => {
        const p = requestCall(s, instant(t));
        return { next: p.next, result: p.allowed };
      });
    const answers = await Promise.all([ask(), ask(), ask()]);
    expect(answers.filter(Boolean)).toHaveLength(1);
  });

  it("an unknown provider reads as closed, and stats come back as counts", async () => {
    const id = `nobody-${Date.now()}` as ProviderId;
    expect((await world.health.breakers([id])).get(id)).toBeUndefined();
    expect(await world.health.updateBreaker(id, (s) => ({ next: s, result: s }))).toEqual(CLOSED);
    const [stats] = await world.health.stats([id], 50);
    expect(stats).toEqual({
      providerId: id,
      succeeded: 0,
      failed: 0,
      unknown: 0,
      p95LatencyMs: null,
    });
  });
});

describe("chaos on PGlite", () => {
  it("25 runs through the real SQL: no duplicates, every run consistent", async () => {
    // Its own database: claim_jobs serves every workspace, so other tests' jobs would mix in.
    const own = await freshDatabase({ nightPayments: true });
    const chaosWorld = postgresWorld(ownerDatabase(own), appDatabase(own));
    const summary = await chaos(() => chaosWorld, 25, { faultRate: 0.3, crashRate: 0.05 });
    await own.close();
    console.log(JSON.stringify(summary.outcomes));
    expect(summary.duplicateLiveCards).toBe(0);
    expect(summary.duplicateTransfers).toBe(0);
    expect(summary.strayCardChargesApproved).toBe(0);
    expect(summary.failures.map((f) => ({ seed: f.seed, problems: f.problems }))).toEqual([]);
    // Not vacuous: most payments really went through.
    expect(summary.outcomes["card voided, transfer settled"] ?? 0).toBeGreaterThan(15);
  }, 180_000);
});

describe("monnifyFromEnv", () => {
  const full = {
    MONNIFY_BASE_URL: "https://sandbox.monnify.com",
    MONNIFY_API_KEY: "MK_TEST_X",
    MONNIFY_SECRET_KEY: "S",
    MONNIFY_WALLET_ACCOUNT_NUMBER: "2592594893",
  };

  it("uses Monnify only when every value is set", () => {
    expect(monnifyFromEnv(full)?.walletAccountNumber).toBe("2592594893");
    expect(monnifyFromEnv({ ...full, MONNIFY_SECRET_KEY: "" })).toBeNull();
    expect(monnifyFromEnv({})).toBeNull();
  });

  it("refuses anything but the sandbox", () => {
    expect(() => monnifyFromEnv({ ...full, MONNIFY_BASE_URL: "https://api.monnify.com" })).toThrow(
      /sandbox/,
    );
  });
});

describe("the replay proof on PGlite", () => {
  it("20 runs through the real SQL: every webhook replayed, each effect on money once", async () => {
    const own = await freshDatabase({ nightPayments: true });
    const replayWorld = postgresWorld(ownerDatabase(own), appDatabase(own));
    const summary = await chaos(() => replayWorld, 20, { replay: true, firstSeed: 500 });
    await own.close();
    console.log(JSON.stringify({ ...summary, failures: summary.failures.length }));
    expect(summary.failures.map((f) => ({ seed: f.seed, problems: f.problems }))).toEqual([]);
    expect(summary.doubleEffects).toBe(0);
    expect(summary.deliveries).toBeGreaterThan(summary.events);
  }, 300_000);
});

describe("the mock webhook secret in the wiring", () => {
  it("is never the repo's test secret unless the environment sets one", () => {
    const deps = workerDeps(appDatabase(pg), systemTimer);
    const forged = signEvent(MOCK_WEBHOOK_SECRET, {
      eventKey: "forged-1",
      kind: "card_capture",
      reference: null,
      cardRef: "x",
      amount: null,
    });
    const receiver = deps.rails.issuers[0]?.webhooks;
    expect(receiver?.verify(forged.rawBody, forged.headers)).toBe(false);
  });
});

describe("receipts on PGlite (ADR 0011, 2.9)", () => {
  const verify = (run: Run) =>
    verifyReceiptChain(
      { receipts: world.receipts, keys: CHAOS_KEYS.keys, sha256Hex },
      run.workspaceId,
    );

  /** As the database owner: switch the triggers off, change a row, switch them back on. */
  async function asOwnerWithTriggersOff(sql: string, params: unknown[]) {
    await owner.transaction(async (tx) => {
      await tx.query("alter table receipts disable trigger user");
      await tx.query(sql, params);
      await tx.query("alter table receipts enable trigger user");
    });
  }

  async function sealedRun(seed: number): Promise<Run & { outcomes: readonly string[] }> {
    const r = await chaosRun(world, { seed, replay: true });
    expect(r.problems).toEqual([]);
    expect(r.chainVerified).toBe(true);
    // The run's own workspace: virtual clocks differ between runs, so the
    // newest receipt by time can belong to another run.
    return { ...r.run, outcomes: [r.observed.cardStatus, r.observed.transferStatus] };
  }

  it("seals real rows with real signatures, and the chain verifies", async () => {
    const run = await sealedRun(7001);
    const rows = await owner.query<{ kind: string; body: { facts: { intent: { id: string } } } }>(
      "select kind, body from receipts where workspace_id = $1 order by seq",
      [run.workspaceId],
    );
    // needs_attention is a question, not an outcome: it may have no receipt.
    const settled = run.outcomes.filter((o) => o !== "needs_attention").length;
    const receipts = rows.filter((r) => r.kind === "receipt").length;
    expect(receipts).toBeGreaterThanOrEqual(settled);
    expect(receipts).toBeLessThanOrEqual(2);
    expect(rows.map((r) => r.body.facts.intent.id)).toContain(run.cardIntentId);
    expect(await verify(run)).toMatchObject({ ok: true });
  }, 60_000);

  it("finds an amount edited with the triggers off", async () => {
    const run = await sealedRun(7002);
    await asOwnerWithTriggersOff(
      `update receipts set canonical = replace(canonical, '"amount_minor":"', '"amount_minor":"9')
       where workspace_id = $1 and seq = 1`,
      [run.workspaceId],
    );
    expect(await verify(run)).toMatchObject({ ok: false, code: "hash_mismatch", seq: 1n });
  }, 60_000);

  it("finds a rewrite whose hashes were all recomputed: only the signature gives it away", async () => {
    const run = await sealedRun(7003);
    await asOwnerWithTriggersOff(
      `update receipts set
         canonical = replace(canonical, '"task":"', '"task":"not '),
         hash = encode(sha256(convert_to('ase-receipt-v1' || chr(10) || workspace_id::text
           || chr(10) || seq::text || chr(10) || coalesce(prev_hash, '') || chr(10)
           || replace(canonical, '"task":"', '"task":"not '), 'UTF8')), 'hex')
       where workspace_id = $1 and seq = (select max(seq) from receipts where workspace_id = $1)`,
      [run.workspaceId],
    );
    const result = await verify(run);
    expect(result).toMatchObject({ ok: false, code: "bad_signature" });
  }, 60_000);

  it("finds the last entry deleted", async () => {
    const run = await sealedRun(7004);
    await asOwnerWithTriggersOff(
      `delete from receipts
       where workspace_id = $1 and seq = (select max(seq) from receipts where workspace_id = $1)`,
      [run.workspaceId],
    );
    const result = await verify(run);
    expect(result.ok).toBe(false);
    expect(["missing_receipt", "stale_receipt"]).toContain(result.ok ? "" : result.code);
  }, 60_000);
});

describe("receiptKeyring", () => {
  it("refuses to run hosted without a signing key", () => {
    expect(() => receiptKeyring({ NODE_ENV: "production" })).toThrow(/RECEIPT_SIGNING_KEY/);
    expect(() => receiptKeyring({ VERCEL: "1" })).toThrow(/RECEIPT_SIGNING_KEY/);
  });

  it("uses the key it is given, and still knows the older public keys", () => {
    const seed = Buffer.alloc(32, 7).toString("base64");
    const older = receiptKeyring({}).signer;
    const ring = receiptKeyring({
      NODE_ENV: "production",
      RECEIPT_SIGNING_KEY: seed,
      RECEIPT_PUBLIC_KEYS: ` ${older.publicKey.publicKey} `,
    });
    expect(ring.ephemeral).toBe(false);
    expect(ring.signer.keyId).toBe(receiptKeyring({ RECEIPT_SIGNING_KEY: seed }).signer.keyId);
    expect(ring.keys.publicKeys().map((k) => k.keyId)).toEqual([ring.signer.keyId, older.keyId]);
    const hash = "a".repeat(64);
    expect(ring.keys.verify(older.keyId, hash, older.sign(hash))).toBe("ok");
  });
});
