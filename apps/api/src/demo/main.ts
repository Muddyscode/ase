/**
 * pnpm demo (ADR 0012, Q2 a): the API, the worker loop, the mock issuers and
 * mock Vercel in one Node process, against APP_DATABASE_URL (ase-dev).
 * Stop it with Ctrl+C. Sandbox only: every card is a mock.
 */
import { postgresDatabase, systemTimer } from "@ase/adapters";
import { serve } from "@hono/node-server";
import { intentCheckerFromEnv, modelFromEnv } from "../model-from-env.js";
import { demoApp, MOCK_VERCEL_PATH } from "./demo-app.js";

const env = process.env;
const url = env["APP_DATABASE_URL"] ?? "";
if (url === "") {
  console.error("Set APP_DATABASE_URL (as ase_app) in .env to run the demo.");
  process.exit(1);
}
if (env["NODE_ENV"] === "production" || env["VERCEL"] === "1") {
  console.error("The demo runs mocks; it never runs hosted.");
  process.exit(1);
}
if (modelFromEnv(env).provider === null) {
  console.warn(
    "No ANTHROPIC_API_KEY or GEMINI_API_KEY: every intent check fails closed, so every request is held for a person.",
  );
}

const port = Number(env["PORT"] ?? "3001");
const db = postgresDatabase(url);
const demo = demoApp(db, {
  checker: intentCheckerFromEnv(env),
  env,
});
if (demo.worker.receiptKeyEphemeral) {
  console.log("Receipts are signed with a key made for this run (no RECEIPT_SIGNING_KEY).");
}

const server = serve({ fetch: demo.app.fetch, port }, (info) => {
  const base = `http://localhost:${info.port}`;
  console.log(`ase demo listening on ${base}`);
  console.log(`mock Vercel invoice: ${base}${MOCK_VERCEL_PATH}/invoices/INV-2026-12`);
  console.log("Leave this window open while Claude Desktop pays. Ctrl+C stops it.");
});

let stopping = false;
const stop = () => {
  stopping = true;
};
process.on("SIGINT", stop);
process.on("SIGTERM", stop);

// The worker loop: claim due jobs (issue cards, apply webhooks, seal receipts).
let lastExpiry = 0;
while (!stopping) {
  let ran = 0;
  try {
    // Once a minute: held intents nobody decided in 24 hours expire.
    if (Date.now() - lastExpiry >= 60_000) {
      lastExpiry = Date.now();
      await demo.deps.member.expireHeld();
    }
    const reports = await demo.runWorkerOnce();
    ran = reports.length;
    for (const r of reports) if (r.kind !== "done") console.log(`job ${r.kind}: ${r.error}`);
  } catch (error) {
    console.error(`worker: ${error instanceof Error ? error.message : String(error)}`);
  }
  if (ran === 0) await systemTimer.after(300).elapsed;
}
server.close();
await db.end();
console.log("ase demo: stopped");
