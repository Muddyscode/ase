/**
 * The webhook, authorisation and worker-tick routes (ADR 0010) over HTTP,
 * with the real mock rails and their real signatures. Execution runs on the
 * in-memory store, which copies the database's walls; the same flow on
 * Postgres is the replay proof in apps/worker.
 */
import {
  MOCK_SIGNATURE_HEADER,
  MOCK_WEBHOOK_SECRET,
  signAuthorisation,
  type MockIssuer,
} from "@ase/adapters";
import { executeIntent, type ExecutionDeps, type Timer } from "@ase/application";
import { memoryExecution, type MemoryExecution } from "@ase/application/test-support";
import { freshDatabase } from "@ase/db/test-support";
import { instant, type Instant, type IntentId, type WorkspaceId } from "@ase/domain";
import { mockRails, sha256Hex } from "@ase/worker/wiring";
import type { Hono } from "hono";
import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createApp } from "../create-app.js";
import { buildDeps } from "../deps.js";
import { pgliteDatabase } from "../test-support/pglite-database.js";

const WS = "11111111-1111-4111-8111-111111111111" as WorkspaceId;
const CARD = "22222222-2222-4222-8222-222222222222" as IntentId;
const MANDATE = "44444444-4444-4444-8444-444444444444";
const SECRET = "a-tick-secret-of-at-least-32-characters";
const CARD_USD = 50_00n;
const CARD_NGN = 80_000_00n;

/** Provider calls answer at once; their deadlines never fire. */
const timer: Timer = { after: () => ({ elapsed: new Promise(() => undefined), cancel() {} }) };

let base: Awaited<ReturnType<typeof freshDatabase>>;
let t: number;
let mem: MemoryExecution;
let issuer: MockIssuer;
let app: Hono;
let execution: ExecutionDeps;

beforeAll(async () => {
  base = await freshDatabase();
});

beforeEach(() => {
  t = 1_800_000_000_000;
  const clock = { now: (): Instant => instant(t) };
  mem = memoryExecution();
  const rails = mockRails({ timer, clock, store: mem.store });
  execution = { store: mem.store, health: mem.health, rails, clock, timer };
  issuer = rails.issuers[0] as MockIssuer;
  app = createApp(buildDeps(pgliteDatabase(base), { clock, execution }), SECRET);
});

async function issuedCard(): Promise<string> {
  mem.topUp(WS, 500_000_00n);
  mem.approve(
    {
      id: CARD,
      workspaceId: WS,
      mandateId: MANDATE,
      rail: "card",
      amountMinor: CARD_USD,
      currency: "USD",
      merchant: "openai.com",
      payeeId: null,
      task: "API credits",
      quote: { sellMinor: CARD_NGN, buyMinor: CARD_USD, rateMicro: 160_000_000_000n },
    },
    instant(t),
  );
  // Only the first issuer, so the card is the one we capture through it.
  await executeIntent({ ...execution, rails: { ...execution.rails, issuers: [issuer] } }, WS, CARD);
  const card = [...issuer.cards.values()][0];
  if (card === undefined) throw new Error("no card issued");
  return card.cardRef;
}

const post = (path: string, body: string, headers: Record<string, string> = {}) =>
  app.request(path, {
    method: "POST",
    body,
    headers: { "content-type": "application/json", ...headers },
  });

const tick = (auth = `Bearer ${SECRET}`) =>
  app.request("/internal/worker/tick", { method: "POST", headers: { authorization: auth } });

const status = () => mem.state.intents.find((i) => i.id === CARD)?.status;

describe("POST /v1/webhooks/:rail/:provider", () => {
  it("a signed capture is stored once, however often it is sent, and settles on the next tick", async () => {
    const ref = await issuedCard();
    const capture = issuer.capture(ref, CARD_USD);
    for (let i = 0; i < 3; i++) {
      const res = await post("/v1/webhooks/card/mock-issuer-a", capture.rawBody, capture.headers);
      expect(res.status).toBe(200);
      expect(await res.json()).toEqual({ received: true });
    }
    expect(mem.state.webhooks).toHaveLength(1);
    expect(mem.state.jobs.filter((j) => j.kind === "apply_webhook")).toHaveLength(1);

    const res = await tick();
    expect(res.status).toBe(200);
    expect(status()).toBe("settled");
    expect(mem.state.settlements.filter((s) => s.kind === "card_capture")).toHaveLength(1);
  });

  it("refuses a bad signature, an unknown provider and an oversized body, storing nothing", async () => {
    const ref = await issuedCard();
    const capture = issuer.capture(ref, CARD_USD);
    const forged = await post("/v1/webhooks/card/mock-issuer-a", capture.rawBody, {
      [MOCK_SIGNATURE_HEADER]: "0".repeat(64),
    });
    expect(forged.status).toBe(401);
    const unknown = await post("/v1/webhooks/card/nobody", capture.rawBody, capture.headers);
    expect(unknown.status).toBe(404);
    const big = await post("/v1/webhooks/card/mock-issuer-a", "x".repeat(70_000), capture.headers);
    expect(big.status).toBe(413);
    // No declared length: the stream is cut off at the limit, not read whole.
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        for (let i = 0; i < 100; i++) controller.enqueue(new Uint8Array(1_024));
        controller.close();
      },
    });
    const chunked = await app.request("/v1/webhooks/card/mock-issuer-a", {
      method: "POST",
      body: stream,
      headers: capture.headers,
      // Node's fetch needs this for a streamed body.
      duplex: "half",
    });
    expect(chunked.status).toBe(413);
    expect(mem.state.webhooks).toHaveLength(0);
  });
});

describe("POST /v1/webhooks/card/:issuer/authorise", () => {
  it("answers once; a replay gets the same answer, never a second decision", async () => {
    const ref = await issuedCard();
    const req = signAuthorisation(MOCK_WEBHOOK_SECRET, {
      requestId: "auth-1",
      cardRef: ref,
      charge: { merchant: "openai.com", amountMinor: CARD_USD, currency: "USD" },
    });
    const first = await post("/v1/webhooks/card/mock-issuer-a/authorise", req.rawBody, req.headers);
    expect(first.status).toBe(200);
    expect(await first.json()).toEqual({ outcome: "approve" });
    const again = await post("/v1/webhooks/card/mock-issuer-a/authorise", req.rawBody, req.headers);
    expect(await again.json()).toEqual({ outcome: "approve" });
    expect(mem.state.authorisations).toHaveLength(1);

    // A new request for a second charge on a single-use card is declined.
    const second = signAuthorisation(MOCK_WEBHOOK_SECRET, {
      requestId: "auth-2",
      cardRef: ref,
      charge: { merchant: "openai.com", amountMinor: 1_00n, currency: "USD" },
    });
    const res = await post(
      "/v1/webhooks/card/mock-issuer-a/authorise",
      second.rawBody,
      second.headers,
    );
    expect((await res.json()) as { outcome: string }).toMatchObject({ outcome: "decline" });
  });

  it("an unsigned request is refused before anything is decided", async () => {
    const ref = await issuedCard();
    const req = signAuthorisation("wrong-secret", {
      requestId: "auth-1",
      cardRef: ref,
      charge: { merchant: "openai.com", amountMinor: CARD_USD, currency: "USD" },
    });
    const res = await post("/v1/webhooks/card/mock-issuer-a/authorise", req.rawBody, req.headers);
    expect(res.status).toBe(401);
    expect(mem.state.authorisations).toHaveLength(0);
  });
});

describe("POST /internal/worker/tick", () => {
  it("refuses a missing or wrong secret", async () => {
    expect((await tick("")).status).toBe(401);
    expect((await tick("Bearer not-the-secret")).status).toBe(401);
  });

  it("is shut when no secret is configured", async () => {
    const shut = createApp(
      buildDeps(pgliteDatabase(base), { clock: execution.clock, execution }),
      null,
    );
    const res = await shut.request("/internal/worker/tick", {
      method: "POST",
      headers: { authorization: "Bearer " },
    });
    expect(res.status).toBe(401);
  });

  it("is unavailable with no database", async () => {
    const res = await createApp(undefined).request("/internal/worker/tick", { method: "POST" });
    expect(res.status).toBe(503);
  });

  it("hashes with SHA-256", () => {
    expect(sha256Hex("abc")).toBe(
      "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad",
    );
  });
});
