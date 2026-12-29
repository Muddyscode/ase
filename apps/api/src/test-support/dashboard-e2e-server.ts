/**
 * The API for the dashboard's end-to-end test (ADR 0013), never for real use.
 *
 * Postgres in memory (PGlite) with every migration, one seeded workspace, an
 * agent whose mandate holds anything above $100, and two held intents. People
 * sign in with HS256 tokens made from E2E_JWT_SECRET, checked by the same
 * verifier production uses. Writes what it seeded to E2E_STATE_FILE.
 *
 * Refuses to start when NODE_ENV is production or on Vercel.
 */
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { writeFileSync } from "node:fs";
import { aesGcmSealer, supabaseTokenVerifier } from "@ase/adapters";
import { intentResponse } from "@ase/contracts";
import { freshDatabase, seedWorkspace } from "@ase/db/test-support";
import { serve } from "@hono/node-server";
import { createApp } from "../create-app.js";
import { buildDeps } from "../deps.js";
import { fakeChecker } from "./fake-checker.js";
import { pgliteDatabase } from "./pglite-database.js";

const env = process.env;
if (env["NODE_ENV"] === "production" || env["VERCEL"] === "1") {
  console.error("The e2e server runs a throwaway database; it never runs hosted.");
  process.exit(1);
}
const secret = env["E2E_JWT_SECRET"] ?? "";
const projectUrl = env["E2E_SUPABASE_URL"] ?? "";
const stateFile = env["E2E_STATE_FILE"] ?? "";
if (secret.length < 32 || projectUrl === "" || stateFile === "") {
  console.error("Set E2E_JWT_SECRET (32+ characters), E2E_SUPABASE_URL and E2E_STATE_FILE.");
  process.exit(1);
}
const port = Number(env["PORT"] ?? "3101");

const pg = await freshDatabase();
const ws = await seedWorkspace(pg, "E2E workspace");
// A second workspace that finished onboarding as a founder, for the home (unit 38).
const founder = await seedWorkspace(pg, "Ledgerline");
await pg.query("update workspaces set audience = 'founder', onboarded_at = now() where id = $1", [
  founder.workspaceId,
]);
// A third, not yet set up, whose owner renames it and chooses who it's for (unit 42).
const fresh = await seedWorkspace(pg, "Settings trial");
// A fourth, set up as a household but with nothing in it yet: no agent, no
// payee, no limits and no payment, for the first day home (screen 63).
const firstDay = { workspaceId: randomUUID(), ownerId: randomUUID() };
await pg.transaction(async (tx) => {
  await tx.query(
    `insert into workspaces (id, name, audience, onboarded_at)
     values ($1, 'First light', 'household', now())`,
    [firstDay.workspaceId],
  );
  await tx.query("insert into auth.users (id) values ($1)", [firstDay.ownerId]);
  await tx.query(
    "insert into members (workspace_id, user_id, role, approval_limit_minor) values ($1, $2, 'owner', null)",
    [firstDay.workspaceId, firstDay.ownerId],
  );
});
// A fifth, an active sandbox, whose owner connects an agent with OAuth (screen 28).
const oauthSandbox = await seedWorkspace(pg, "Sandbox: Ada");
await pg.query(
  "update workspaces set kind = 'sandbox', sandbox_status = 'active', daily_intent_limit = 50 where id = $1",
  [oauthSandbox.workspaceId],
);
// A sixth, not set up yet, whose owner finishes setup from start to end.
const newcomer = await seedWorkspace(pg, "Bola Kitchens");
await pg.query(
  "update workspaces set kind = 'sandbox', sandbox_status = 'active', daily_intent_limit = 50 where id = $1",
  [newcomer.workspaceId],
);
// One unread notice for the founder's owner, for the bell and screen 60 (unit 39).
await pg.query(
  `insert into notifications (workspace_id, user_id, kind, title, body, summary_day)
   values ($1, $2, 'daily_summary', 'Your agent paid 3 bills today',
     'All three were inside your rules.', (now() at time zone 'Africa/Lagos')::date)`,
  [founder.workspaceId, founder.ownerId],
);

// The developer screens (unit 43): the owner has an email, so they can ask
// for a key, and one request àṣẹ already approved waits for its key.
await pg.query("update auth.users set email = 'owner@e2e.test' where id = $1", [ws.ownerId]);
await pg.query(
  `insert into key_requests (source, workspace_id, requested_by, email, name, use_case,
     environment, scopes, status, decided_by, decided_at)
   select 'app', w.id, $2, 'owner@e2e.test', 'E2E owner', 'Pay our cloud bills', w.kind,
     array['payments:create', 'receipts:read'], 'approved', $2, now()
   from workspaces w where w.id = $1`,
  [ws.workspaceId, ws.ownerId],
);

const twelve = randomUUID().replace(/-/g, "").slice(0, 12);
const agentKey = `ase_sk_${twelve}_${randomUUID().replace(/-/g, "")}`;
const agentId = randomUUID();
await pg.transaction(async (tx) => {
  await tx.query(
    `insert into agents (id, workspace_id, name, api_key_hash, key_prefix, status)
     values ($1, $2, 'Infra agent', $3, $4, 'active')`,
    [agentId, ws.workspaceId, createHash("sha256").update(agentKey).digest("hex"), `ase_${twelve}`],
  );
  await tx.query(
    `insert into mandates (workspace_id, agent_id, version, purpose, currency, period,
       budget_minor, single_cap_minor, approval_threshold_minor, payee_rules,
       max_requests_per_hour, active_from)
     values ($1, $2, 1, 'Keep our infrastructure paid', 'USD', 'month', 100000, 20000,
       10000, '{"card": {"mode": "allow", "merchants": ["vercel.com"]}}',
       600, now() - interval '1 day')`,
    [ws.workspaceId, agentId],
  );
});

const app = createApp(
  buildDeps(pgliteDatabase(pg), {
    checker: fakeChecker(),
    tokens: supabaseTokenVerifier({ projectUrl, jwtSecret: secret }),
    // Test addresses are never resolved, and each run seals with a key made now.
    webhooks: {
      guard: { check: () => Promise.resolve("ok" as const) },
      sealer: aesGcmSealer(randomBytes(32).toString("base64")),
    },
  }),
);

async function hold(minor: string, task: string): Promise<string> {
  const res = await app.request("/v1/intents", {
    method: "POST",
    headers: {
      authorization: `Bearer ${agentKey}`,
      "content-type": "application/json",
      "idempotency-key": randomUUID(),
    },
    body: JSON.stringify({
      rail: "card",
      amount: { minor, currency: "USD" },
      merchant: "vercel.com",
      task,
      reason: "Vercel hosts our product",
    }),
  });
  const body = intentResponse.parse(await res.json());
  if (body.status !== "awaiting_approval")
    throw new Error(`expected a held intent, got ${body.status}`);
  return body.id;
}

const approveId = await hold("15000", "Pay the Vercel invoice for December");
const rejectId = await hold("12500", "Buy a second Vercel seat");

writeFileSync(
  stateFile,
  JSON.stringify({
    userId: ws.approverId,
    ownerId: ws.ownerId,
    founderOwnerId: founder.ownerId,
    settingsOwnerId: fresh.ownerId,
    firstDayOwnerId: firstDay.ownerId,
    oauthOwnerId: oauthSandbox.ownerId,
    newcomerOwnerId: newcomer.ownerId,
    workspaceId: ws.workspaceId,
    approveId,
    rejectId,
  }),
);

serve({ fetch: app.fetch, port }, (info) => {
  console.log(`e2e api listening on http://localhost:${info.port}`);
});
