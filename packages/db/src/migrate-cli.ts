/**
 * pnpm db:migrate
 *
 * Applies every pending migration to the database in DATABASE_URL (read from
 * the repo's .env). Prints what it applied and what was already there.
 */
import { fileURLToPath } from "node:url";
import postgres from "postgres";
import { loadMigrations, migrate } from "./migrate";
import { postgresTarget } from "./postgres-target";

// Read the repo's .env if there is one. In CI, DATABASE_URL comes from the
// job's environment instead, so a missing file is not an error.
try {
  process.loadEnvFile(fileURLToPath(new URL("../../../.env", import.meta.url)));
} catch (error) {
  if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
}

const url = process.env["DATABASE_URL"];
if (url === undefined || url === "") {
  console.error("DATABASE_URL is not set. Put the Supabase session pooler URL in .env.");
  process.exit(1);
}

const dir = fileURLToPath(new URL("../../../db/migrations", import.meta.url));
// max 1: migrations run one at a time; onnotice quiets "already exists" notices.
const sql = postgres(url, { max: 1, onnotice: () => undefined });
try {
  const result = await migrate(postgresTarget(sql), await loadMigrations(dir));
  for (const name of result.skipped) console.log(`already applied  ${name}`);
  for (const name of result.applied) console.log(`applied          ${name}`);
  console.log(result.applied.length === 0 ? "Nothing to do." : "Done.");
} finally {
  await sql.end();
}
