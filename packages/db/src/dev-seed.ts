/**
 * pnpm dev:seed
 *
 * Makes a demo workspace on a development database: one agent whose job is
 * "Keep our infrastructure paid", with a $400 monthly budget, a $200 cap per
 * payment, approval above $100, and dollar cards only for vercel.com,
 * openai.com and anthropic.com, and N1,000,000 of sandbox naira in the
 * wallet for the worker to fund payments from. Also an owner, so a person can
 * approve held intents with `pnpm approve` before the dashboard exists (ADR
 * 0012, Q7): a bare auth user with no password, who cannot sign in. Prints the
 * agent's key once; only its hash is stored, so a lost key means running this again.
 *
 * Refuses anything but a local database or the ase-dev project, so it can
 * never touch production. Each run makes a new workspace.
 */
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import postgres from "postgres";

try {
  process.loadEnvFile(fileURLToPath(new URL("../../../.env", import.meta.url)));
} catch (error) {
  if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
}

const ASE_DEV_REF = "idekuqyudgoszffuytyt";
const url = process.env["DATABASE_URL"];
if (url === undefined || url === "") {
  console.error("DATABASE_URL is not set. Put the Supabase session pooler URL in .env.");
  process.exit(1);
}
const host = new URL(url).hostname;
const username = decodeURIComponent(new URL(url).username);
const isLocal = host === "localhost" || host === "127.0.0.1";
if (!isLocal && !username.includes(ASE_DEV_REF) && !host.includes(ASE_DEV_REF)) {
  console.error("Refusing to seed: DATABASE_URL is neither local nor the ase-dev project.");
  process.exit(1);
}

const ALNUM = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789";

/** Random letters and digits. Rejection sampling, so every character is equally likely. */
function randomAlnum(length: number): string {
  let out = "";
  while (out.length < length) {
    for (const byte of randomBytes(length * 2)) {
      // 248 = 4 * 62: bytes at or above it would favour the first characters.
      if (byte < 248 && out.length < length) out += ALNUM[byte % 62];
    }
  }
  return out;
}

/** N1,000,000.00 of sandbox naira, in kobo. */
const TOP_UP_KOBO = "100000000";

const twelve = randomAlnum(12);
const key = `ase_sk_${twelve}_${randomAlnum(32)}`;
const workspaceId = randomUUID();
const agentId = randomUUID();
const ownerId = randomUUID();

const sql = postgres(url, { max: 1, onnotice: () => undefined });
try {
  await sql.begin(async (tx) => {
    await tx`insert into public.workspaces (id, name) values (${workspaceId}, 'Demo: founder tools')`;
    // A demo owner: no password, so nobody can sign in as them (ADR 0012, Q7).
    await tx`
      insert into auth.users (id, aud, role, email)
      values (${ownerId}, 'authenticated', 'authenticated',
              ${`owner-${workspaceId.slice(0, 8)}@demo.ase.invalid`})`;
    await tx`
      insert into public.members (workspace_id, user_id, role)
      values (${workspaceId}, ${ownerId}, 'owner')`;
    await tx`
      insert into public.agents (id, workspace_id, name, api_key_hash, key_prefix)
      values (${agentId}, ${workspaceId}, 'Infra agent',
              ${createHash("sha256").update(key, "utf8").digest("hex")}, ${`ase_${twelve}`})`;
    await tx`
      insert into public.mandates (workspace_id, agent_id, version, purpose, currency, period,
        budget_minor, single_cap_minor, approval_threshold_minor, payee_rules,
        max_requests_per_hour, active_from)
      values (${workspaceId}, ${agentId}, 1, 'Keep our infrastructure paid', 'USD', 'month',
        40000, 20000, 10000,
        ${sql.json({
          card: { mode: "allow", merchants: ["vercel.com", "openai.com", "anthropic.com"] },
        })},
        30, now())`;
    // Sandbox money for the worker to fund payments from (ADR 0009, 2.4):
    // N1,000,000.00 from `external` into the wallet. Not real money.
    const txn = randomUUID();
    await tx`
      insert into public.ledger_accounts (workspace_id, kind, currency)
      values (${workspaceId}, 'external', 'NGN'), (${workspaceId}, 'wallet', 'NGN')`;
    await tx`
      insert into public.ledger_entries (workspace_id, txn_id, account_id, amount_minor, currency)
      select ${workspaceId}, ${txn}, a.id,
             case a.kind when 'external' then -${TOP_UP_KOBO}::bigint else ${TOP_UP_KOBO}::bigint end,
             'NGN'
      from public.ledger_accounts a where a.workspace_id = ${workspaceId}`;
  });
  console.log(`Workspace  ${workspaceId}`);
  console.log(`Agent      ${agentId}`);
  console.log(`Owner      ${ownerId}  (approves held intents: pnpm approve <intentId>)`);
  console.log("");
  console.log("Agent key (shown once, never stored; keep it out of git and chat):");
  console.log(key);
} finally {
  await sql.end();
}
