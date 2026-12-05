/**
 * pnpm --filter @ase/api bench
 *
 * Times POST /v1/intents end to end, in-process (no HTTP socket), against
 * the database in APP_DATABASE_URL as ase_app, with the agent key in
 * ASE_AGENT_KEY (from pnpm dev:seed). Prints p50, p95, p99 and the number of
 * database round trips per request.
 *
 *   BENCH_N       requests to send (default 300)
 *   BENCH_RTT_MS  extra delay added to every round trip, to model the
 *                 network between Vercel and Supabase (default 0)
 *
 * Every request is a real, recorded intent of 1 cent to vercel.com, so run
 * it on a development database only. After the mandate's hourly request
 * limit the answers are "blocked", which runs the same queries.
 */
import { fileURLToPath } from "node:url";
import { performance } from "node:perf_hooks";
import { randomUUID } from "node:crypto";
import { postgresDatabase, type Database, type Sql } from "@ase/adapters";
import { createApp } from "../src/create-app.js";
import { buildDeps } from "../src/deps.js";

try {
  process.loadEnvFile(fileURLToPath(new URL("../../../.env", import.meta.url)));
} catch (error) {
  if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
}

const url = process.env["APP_DATABASE_URL"];
const key = process.env["ASE_AGENT_KEY"];
if (!url || !key) {
  console.error("Set APP_DATABASE_URL and ASE_AGENT_KEY (pnpm dev:seed prints a key).");
  process.exit(1);
}
const n = Number(process.env["BENCH_N"] ?? "300");
const rtt = Number(process.env["BENCH_RTT_MS"] ?? "0");

let trips = 0;
const pause = () => (rtt > 0 ? new Promise((r) => setTimeout(r, rtt)) : Promise.resolve());
const counted = (sql: Sql): Sql => ({
  async query(text, params) {
    trips += 1;
    await pause();
    return sql.query(text, params);
  },
});
const real = postgresDatabase(url);
const db: Database = {
  ...counted(real),
  async transaction(fn) {
    trips += 2; // begin and commit
    await pause();
    const out = await real.transaction((tx) => fn(counted(tx)));
    await pause();
    return out;
  },
};
const app = createApp(buildDeps(db));

const body = JSON.stringify({
  rail: "card",
  amount: { minor: "1", currency: "USD" },
  merchant: "vercel.com",
  task: "Benchmark",
  reason: "Timing the decision path",
});

const once = async () => {
  const res = await app.request("/v1/intents", {
    method: "POST",
    headers: {
      authorization: `Bearer ${key}`,
      "content-type": "application/json",
      "idempotency-key": randomUUID(),
    },
    body,
  });
  if (res.status !== 201) throw new Error(`status ${res.status}: ${await res.text()}`);
  return ((await res.json()) as { status: string }).status;
};

for (let i = 0; i < 10; i++) await once(); // warm up: connection, JIT
trips = 0;
const times: number[] = [];
const statuses = new Map<string, number>();
for (let i = 0; i < n; i++) {
  const t = performance.now();
  const status = await once();
  times.push(performance.now() - t);
  statuses.set(status, (statuses.get(status) ?? 0) + 1);
}
times.sort((a, b) => a - b);
const pct = (p: number) =>
  times[Math.min(times.length - 1, Math.ceil((p / 100) * times.length) - 1)]!;
console.log(`requests ${n}, extra round-trip delay ${rtt} ms`);
console.log(
  `p50 ${pct(50).toFixed(1)} ms  p95 ${pct(95).toFixed(1)} ms  p99 ${pct(99).toFixed(1)} ms`,
);
console.log(`round trips per request ${(trips / n).toFixed(1)}`);
console.log(`answers ${JSON.stringify(Object.fromEntries(statuses))}`);
await real.end();
