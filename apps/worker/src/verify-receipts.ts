/**
 * pnpm --filter @ase/worker verify-receipts
 *
 * Checks every workspace's receipt chain from the rows alone: each hash,
 * each link, each signature, and that every finished payment's latest entry
 * matches it (ADR 0011, 2.7). Exits 1 on the first broken chain.
 */
import { postgresDatabase, systemTimer } from "@ase/adapters";
import { verifyAllChains } from "@ase/application";
import { workerDeps } from "./wiring";

const url = process.env["APP_DATABASE_URL"];
if (url === undefined || url === "") {
  console.error("Set APP_DATABASE_URL (as ase_app) in .env to verify receipts.");
  process.exit(1);
}
const db = postgresDatabase(url);
try {
  const deps = workerDeps(db, systemTimer, undefined, process.env);
  if (deps.receiptKeyEphemeral) {
    console.warn(
      "No RECEIPT_SIGNING_KEY set: only receipts signed by keys in RECEIPT_PUBLIC_KEYS can verify.",
    );
  }
  const verdicts = await verifyAllChains(deps.verify);
  let broken = 0;
  for (const { workspaceId, result } of verdicts) {
    if (result.ok) {
      console.log(`ok      ${workspaceId}  ${result.entries} entries  head ${result.head ?? "-"}`);
    } else {
      broken += 1;
      const where = result.seq === null ? `intent ${result.intentId ?? "?"}` : `seq ${result.seq}`;
      console.log(`BROKEN  ${workspaceId}  ${result.code} at ${where}: ${result.detail}`);
    }
  }
  console.log(`${verdicts.length} workspaces checked, ${broken} broken.`);
  process.exitCode = broken === 0 ? 0 : 1;
} finally {
  await db.end();
}
