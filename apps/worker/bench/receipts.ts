/**
 * pnpm --filter @ase/worker bench:receipts
 *
 * The Optimizer numbers for ADR 0011: what sealing one receipt costs, and
 * how long verifying a whole chain takes. Development databases only: it
 * makes a throwaway workspace with BENCH_N blocked intents, seals each one
 * (as ase_app, through the real triggers), then reads and verifies the chain.
 *
 *   BENCH_OWNER_URL  owner connection, to create the workspace and intents
 *   APP_DATABASE_URL ase_app connection, to seal and verify
 *   BENCH_N          intents (default 10000)
 */
import { fileURLToPath } from "node:url";
import { performance } from "node:perf_hooks";
import { randomUUID } from "node:crypto";
import { postgresDatabase, systemTimer } from "@ase/adapters";
import { sealReceipt } from "@ase/application";
import { verifyChain, type IntentId, type WorkspaceId } from "@ase/domain";
import { workerDeps } from "../src/wiring";

try {
  process.loadEnvFile(fileURLToPath(new URL("../../../.env", import.meta.url)));
} catch (error) {
  if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
}

const ownerUrl = process.env["BENCH_OWNER_URL"] ?? "";
const appUrl = process.env["APP_DATABASE_URL"] ?? "";
if (ownerUrl === "" || appUrl === "") {
  console.error("Set BENCH_OWNER_URL and APP_DATABASE_URL (a development database only).");
  process.exit(1);
}
const N = Number(process.env["BENCH_N"] ?? "10000");

const owner = postgresDatabase(ownerUrl);
const app = postgresDatabase(appUrl);
const pct = (xs: number[], p: number) =>
  xs[Math.min(xs.length - 1, Math.floor((p / 100) * xs.length))]!.toFixed(2);

try {
  const ws = randomUUID();
  const agent = randomUUID();
  await owner.transaction(async (tx) => {
    await tx.query("insert into workspaces (id, name) values ($1, 'Receipt bench')", [ws]);
    await tx.query(
      `insert into agents (id, workspace_id, name, api_key_hash, key_prefix)
       values ($1, $2, 'Bench agent', $3, $4)`,
      [agent, ws, "0".repeat(64), `ase_${randomUUID().replaceAll("-", "").slice(0, 12)}`],
    );
    await tx.query(
      `insert into mandates (workspace_id, agent_id, version, purpose, currency, period,
         budget_minor, single_cap_minor, approval_threshold_minor, payee_rules,
         max_requests_per_hour, active_from)
       values ($1, $2, 1, 'Bench', 'USD', 'month', 40000, 20000, 10000,
         '{"card": {"mode": "allow", "merchants": ["vercel.com"]}}', 60, now())`,
      [ws, agent],
    );
    await tx.query(
      `insert into spend_intents (workspace_id, agent_id, mandate_id, idempotency_key,
         request_hash, rail, amount_minor, currency, merchant, task, reason, status)
       select $1, $2, m.id, 'bench-' || g, repeat('0', 64), 'card', 100, 'USD',
         'not-allowed.example', 'Bench task', 'Bench reason', 'blocked'
       from mandates m, generate_series(1, $3::int) g where m.agent_id = $2`,
      [ws, agent, N],
    );
  });
  const ids = (
    await owner.query<{ id: string }>(
      "select id from spend_intents where workspace_id = $1 order by created_at, id",
      [ws],
    )
  ).map((r) => r.id);

  const deps = workerDeps(app, systemTimer, undefined, {});
  const seal: number[] = [];
  const t0 = performance.now();
  for (const id of ids) {
    const s = performance.now();
    await sealReceipt(deps.seal, ws as WorkspaceId, id as IntentId);
    seal.push(performance.now() - s);
  }
  const sealTotal = performance.now() - t0;
  seal.sort((x, y) => x - y);
  // What the worker would do next: mark the jobs done, so completeness counts them.
  await owner.query(
    "update outbox set status = 'done' where workspace_id = $1 and kind = 'seal_receipt'",
    [ws],
  );

  const r0 = performance.now();
  const snap = await deps.verify.receipts.snapshot(ws as WorkspaceId);
  const read = performance.now() - r0;
  // Split the check: signatures, hashes, and everything else (parsing, comparing facts).
  let sigMs = 0;
  let hashMs = 0;
  const v0 = performance.now();
  const result = verifyChain(
    ws,
    snap.entries,
    {
      sha256Hex: (text) => {
        const a = performance.now();
        const h = deps.verify.sha256Hex(text);
        hashMs += performance.now() - a;
        return h;
      },
      verifySignature: (k, m, s) => {
        const a = performance.now();
        const r = deps.verify.keys.verify(k, m, s);
        sigMs += performance.now() - a;
        return r;
      },
    },
    snap.current,
  );
  const verify = performance.now() - v0;

  console.log(
    JSON.stringify(
      {
        intents: N,
        seal_ms: { p50: pct(seal, 50), p95: pct(seal, 95), p99: pct(seal, 99) },
        seal_total_s: (sealTotal / 1000).toFixed(1),
        verify: {
          ok: result.ok,
          entries: snap.entries.length,
          read_ms: read.toFixed(0),
          check_ms: verify.toFixed(0),
          signatures_ms: sigMs.toFixed(0),
          sha256_ms: hashMs.toFixed(0),
          rest_ms: (verify - sigMs - hashMs).toFixed(0),
          per_entry_us: ((verify * 1000) / snap.entries.length).toFixed(1),
        },
      },
      null,
      2,
    ),
  );
} finally {
  await Promise.all([owner.end(), app.end()]);
}
