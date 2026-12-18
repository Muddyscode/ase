/**
 * The worker process (ADR 0009, 2.10): claim due jobs from the outbox, run
 * them, repeat. Runs locally and in CI only until Unit 9 decides hosting
 * (ADR 0009 Q2). Stop it with Ctrl+C; a job cut off mid-way runs again
 * when its lease ends, and every job is safe to run twice.
 */
import {
  aesGcmSealer,
  dnsAddressGuard,
  fetchWebhookSender,
  nodeWebhookCrypto,
  postgresDatabase,
  postgresWebhookOutbox,
  systemTimer,
} from "@ase/adapters";
import { deliverWebhooks, runWorker } from "@ase/application";
import { instant } from "@ase/domain";
import { workerDeps } from "./wiring";

const POLL_MS = 1_000;
/** Held intents are checked for expiry once a minute (ADR 0013, 2.6). */
const EXPIRY_EVERY_MS = 60_000;
const BATCH = 10;

const url = process.env["APP_DATABASE_URL"];
if (url === undefined || url === "") {
  console.error("Set APP_DATABASE_URL (as ase_app) in .env to run the worker.");
  process.exit(1);
}

const db = postgresDatabase(url);
const deps = workerDeps(db, systemTimer, undefined, process.env);
if (deps.receiptKeyEphemeral) {
  console.log(
    "ase worker: no RECEIPT_SIGNING_KEY, so receipts are signed with a key made for this run " +
      "and will not verify after a restart. Fine for trying things out locally.",
  );
}
// Webhooks to agents (unit 29): only with WEBHOOK_SECRET_KEY, the same key the API seals with.
const sealer = aesGcmSealer(process.env["WEBHOOK_SECRET_KEY"]);
const sendWebhooks =
  sealer === null
    ? null
    : () =>
        deliverWebhooks({
          outbox: postgresWebhookOutbox(db),
          sender: fetchWebhookSender(),
          sealer,
          crypto: nodeWebhookCrypto,
          guard: dnsAddressGuard(),
          clock: { now: () => instant(Date.now()) },
        });
let stopping = false;
process.on("SIGINT", () => (stopping = true));
process.on("SIGTERM", () => (stopping = true));

console.log(
  `ase worker: polling the outbox; cards and bills on mocks, transfers via ${deps.transfersVia}`,
);
let lastExpiry = 0;
while (!stopping) {
  let ran = 0;
  if (Date.now() - lastExpiry >= EXPIRY_EVERY_MS) {
    lastExpiry = Date.now();
    try {
      const { expired } = await deps.expireHeld();
      if (expired > 0) console.log(`expired ${expired} held intent(s) nobody decided in 24 hours`);
    } catch (error) {
      console.error(`expiry failed: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  try {
    const reports = await runWorker(deps, BATCH);
    ran = reports.length;
    for (const r of reports) if (r.kind !== "done") console.log(`job ${r.kind}: ${r.error}`);
  } catch (error) {
    // The claim itself failed (database unreachable): wait and try again.
    console.error(`claim failed: ${error instanceof Error ? error.message : String(error)}`);
  }
  if (sendWebhooks !== null) {
    try {
      const { delivered, failed } = await sendWebhooks();
      if (delivered + failed > 0) console.log(`webhooks: ${delivered} sent, ${failed} to retry`);
    } catch (error) {
      console.error(`webhooks failed: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  if (ran < BATCH) await systemTimer.after(POLL_MS).elapsed;
}
await db.end();
console.log("ase worker: stopped");
