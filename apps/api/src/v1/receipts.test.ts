/**
 * GET /v1/receipts/keys and GET /v1/receipts/:intentId against a real schema
 * (PGlite, every migration, connected as ase_app). ADR 0011, 2.5.
 */
import { createHash, createPublicKey, randomUUID, verify } from "node:crypto";
import { sealReceipt, type Clock } from "@ase/application";
import { instant, type IntentId, type WorkspaceId } from "@ase/domain";
import { freshDatabase, seedWorkspace, type SeededWorkspace } from "@ase/db/test-support";
import { systemTimer } from "@ase/adapters";
import { workerDeps } from "@ase/worker/wiring";
import type { PGlite } from "@electric-sql/pglite";
import type { Hono } from "hono";
import { beforeAll, describe, expect, it } from "vitest";
import { createApp } from "../create-app.js";
import { buildDeps } from "../deps.js";
import { fakeChecker } from "../test-support/fake-checker.js";
import { pgliteDatabase } from "../test-support/pglite-database.js";

const clock: Clock = { now: () => instant(Date.now() + 2 * 86_400_000) };
const SPKI_PREFIX = Buffer.from("302a300506032b6570032100", "hex");

let db: PGlite;
let app: Hono;
let wired: ReturnType<typeof workerDeps>;
let a: SeededWorkspace;

async function makeAgent(ws: SeededWorkspace): Promise<string> {
  const twelve = randomUUID().replaceAll("-", "").slice(0, 12);
  const key = `ase_sk_${twelve}_${randomUUID().replaceAll("-", "")}`;
  const agentId = randomUUID();
  await db.transaction(async (tx) => {
    await tx.query(
      `insert into agents (id, workspace_id, name, api_key_hash, key_prefix)
       values ($1, $2, 'Receipt agent', $3, $4)`,
      [agentId, ws.workspaceId, createHash("sha256").update(key).digest("hex"), `ase_${twelve}`],
    );
    await tx.query(
      `insert into mandates (workspace_id, agent_id, version, purpose, currency, period,
         budget_minor, single_cap_minor, approval_threshold_minor, payee_rules,
         max_requests_per_hour, active_from)
       values ($1, $2, 1, 'Keep our infrastructure paid', 'USD', 'month', 40000, 20000,
         10000, '{"card": {"mode": "allow", "merchants": ["vercel.com"]}}',
         60, now() - interval '1 day')`,
      [ws.workspaceId, agentId],
    );
  });
  return key;
}

/** A card to a merchant the mandate does not allow: blocked at once, so it has a receipt to seal. */
async function blockedIntent(key: string): Promise<string> {
  const res = await app.request("/v1/intents", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      authorization: `Bearer ${key}`,
      "idempotency-key": randomUUID(),
    },
    body: JSON.stringify({
      rail: "card",
      amount: { minor: "2000", currency: "USD" },
      merchant: "not-allowed.example",
      task: "Buy something",
      reason: "Testing receipts",
    }),
  });
  const body = (await res.json()) as { id: string; status: string };
  expect(body.status).toBe("blocked");
  return body.id;
}

const getReceipt = async (key: string | null, id: string) =>
  await app.request(`/v1/receipts/${id}`, {
    headers: key === null ? {} : { authorization: `Bearer ${key}` },
  });

beforeAll(async () => {
  db = await freshDatabase({ nightPayments: true });
  a = await seedWorkspace(db, "Workspace A");
  const pg = pgliteDatabase(db);
  wired = workerDeps(pg, systemTimer, clock, {});
  app = createApp(
    buildDeps(pg, { clock, checker: fakeChecker(), execution: wired, receipts: wired.verify }),
  );
});

describe("GET /v1/receipts/keys", () => {
  it("is public and lists the signing key", async () => {
    const res = await app.request("/v1/receipts/keys");
    expect(res.status).toBe(200);
    const { keys } = (await res.json()) as { keys: { keyId: string; algorithm: string }[] };
    expect(keys.length).toBe(1);
    expect(keys[0]?.algorithm).toBe("Ed25519");
    expect(keys[0]?.keyId).toMatch(/^[0-9a-f]{16}$/);
  });
});

describe("GET /v1/receipts/:intentId", () => {
  it("returns a sealed receipt whose signature checks out with the public key alone", async () => {
    const key = await makeAgent(a);
    const intentId = await blockedIntent(key);
    // Not sealed yet: the outbox job has not run.
    expect((await getReceipt(key, intentId)).status).toBe(404);

    await sealReceipt(wired.seal, a.workspaceId as WorkspaceId, intentId as IntentId);

    const res = await getReceipt(key, intentId);
    expect(res.status).toBe(200);
    const view = (await res.json()) as {
      entries: {
        seq: string;
        kind: string;
        canonical: string;
        body: { facts: { status: string } };
        hash: string;
        signature: string;
        keyId: string;
      }[];
      keys: { keyId: string; publicKey: string }[];
    };
    expect(view.entries.length).toBe(1);
    const entry = view.entries[0]!;
    expect(entry.kind).toBe("receipt");
    expect(entry.seq).toMatch(/^\d+$/);
    expect(entry.body.facts.status).toBe("blocked");
    const pub = view.keys.find((k) => k.keyId === entry.keyId)!;
    const publicKey = createPublicKey({
      key: Buffer.concat([SPKI_PREFIX, Buffer.from(pub.publicKey, "base64")]),
      format: "der",
      type: "spki",
    });
    const ok = verify(
      null,
      Buffer.from(entry.hash, "ascii"),
      publicKey,
      Buffer.from(entry.signature, "base64"),
    );
    expect(ok).toBe(true);
  });

  it("answers the same 404 for another agent's intent, a bad id and no receipt", async () => {
    const owner = await makeAgent(a);
    const other = await makeAgent(a);
    const intentId = await blockedIntent(owner);
    await sealReceipt(wired.seal, a.workspaceId as WorkspaceId, intentId as IntentId);

    const theirs = await getReceipt(other, intentId);
    const bad = await getReceipt(other, "not-a-uuid");
    const none = await getReceipt(other, randomUUID());
    for (const res of [theirs, bad, none]) {
      expect(res.status).toBe(404);
      expect(((await res.json()) as { error: { code: string } }).error.code).toBe("not_found");
    }
  });

  it("keeps sealing past nine entries: seq is ordered as a number, not as text", async () => {
    // Regression: "order by seq" on a "seq::text as seq" column sorted "9"
    // after "10", so the 11th seal read the wrong head and was refused.
    const key = await makeAgent(a);
    const ids: string[] = [];
    for (let i = 0; i < 12; i++) ids.push(await blockedIntent(key));
    for (const id of ids) {
      await sealReceipt(wired.seal, a.workspaceId as WorkspaceId, id as IntentId);
    }
    const { entries } = await wired.verify.receipts.snapshot(a.workspaceId as WorkspaceId);
    expect(entries.length).toBeGreaterThan(10);
    entries.forEach((e, i) => expect(e.seq).toBe(BigInt(i + 1)));
    const last = await getReceipt(key, ids[11]!);
    expect(last.status).toBe(200);
  });

  it("needs an agent key", async () => {
    expect((await getReceipt(null, randomUUID())).status).toBe(401);
    expect((await getReceipt("ase_sk_wrong", randomUUID())).status).toBe(401);
  });
});
