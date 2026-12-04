/**
 * The migration runner (ADR 0005, section 2.3).
 *
 * Applies db/migrations/NNNN_name.sql in filename order, each in its own
 * transaction, and records the file's SHA-256 in schema_migrations. A file
 * that was applied and has since changed is refused: a mistake is fixed by a
 * new migration, never by editing an old one.
 */
import { createHash } from "node:crypto";
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";

/** The few things the runner needs from a database connection. */
export interface SqlTarget {
  /** Run one or more statements with no parameters. */
  exec(sql: string): Promise<void>;
  /** Run one statement with $1, $2 ... parameters and return its rows. */
  rows<T extends object>(sql: string, params?: readonly unknown[]): Promise<T[]>;
  /** Run `fn` in a transaction: commit if it resolves, roll back if it throws. */
  transaction<T>(fn: (tx: SqlTarget) => Promise<T>): Promise<T>;
}

export interface Migration {
  readonly name: string;
  readonly sql: string;
  readonly checksum: string;
}

export class MigrationChangedError extends Error {
  constructor(readonly migration: string) {
    super(
      `Migration ${migration} was already applied and has changed since. ` +
        "Never edit an applied migration; add a new one.",
    );
  }
}

const FILE = /^\d{4}_[a-z0-9_]+\.sql$/;

/**
 * Line endings are normalised before hashing, so a Windows checkout with CRLF
 * gives the same checksum as Linux CI.
 */
export function checksum(sql: string): string {
  return createHash("sha256").update(sql.replace(/\r\n/g, "\n"), "utf8").digest("hex");
}

export async function loadMigrations(dir: string): Promise<Migration[]> {
  const names = (await readdir(dir)).filter((n) => n.endsWith(".sql")).sort();
  const bad = names.find((n) => !FILE.test(n));
  if (bad !== undefined) throw new Error(`Migration file name ${bad} is not NNNN_name.sql`);
  const numbers = names.map((n) => n.slice(0, 4));
  if (new Set(numbers).size !== numbers.length) throw new Error("Two migrations share a number");
  return Promise.all(
    names.map(async (name) => {
      const sql = await readFile(join(dir, name), "utf8");
      return { name, sql, checksum: checksum(sql) };
    }),
  );
}

/** A fixed key for pg_advisory_xact_lock, so two runners never interleave. */
const LOCK_KEY = 4_204_017;

/**
 * Only the migration owner may see or change schema_migrations. Supabase
 * grants new public tables to its Data API roles, and a migration may grant
 * "all tables in schema public" to a role, so this runs at the start and
 * again inside every migration's transaction. A role that could write here
 * could mark a security fix as applied, and the runner would skip it.
 */
export const LOCK_DOWN = `
  revoke all on public.schema_migrations from public;
  alter table public.schema_migrations enable row level security;
  do $$
  declare r text;
  begin
    foreach r in array array['anon', 'authenticated', 'service_role', 'ase_app'] loop
      if exists (select 1 from pg_roles where rolname = r) then
        execute format('revoke all on public.schema_migrations from %I', r);
      end if;
    end loop;
  end $$;
`;

export interface MigrateResult {
  readonly applied: readonly string[];
  readonly skipped: readonly string[];
}

export async function migrate(
  db: SqlTarget,
  migrations: readonly Migration[],
): Promise<MigrateResult> {
  await db.exec(`
    create table if not exists public.schema_migrations (
      name text primary key,
      checksum text not null,
      applied_at timestamptz not null default now()
    );
  `);
  await db.exec(LOCK_DOWN);

  const applied: string[] = [];
  const skipped: string[] = [];
  for (const m of migrations) {
    const done = await db.transaction(async (tx) => {
      await tx.rows("select pg_advisory_xact_lock($1)", [LOCK_KEY]);
      const found = await tx.rows<{ checksum: string }>(
        "select checksum from public.schema_migrations where name = $1",
        [m.name],
      );
      const previous = found[0];
      if (previous !== undefined) {
        if (previous.checksum !== m.checksum) throw new MigrationChangedError(m.name);
        return false;
      }
      await tx.exec(m.sql);
      await tx.exec(LOCK_DOWN);
      await tx.rows("insert into public.schema_migrations (name, checksum) values ($1, $2)", [
        m.name,
        m.checksum,
      ]);
      return true;
    });
    (done ? applied : skipped).push(m.name);
  }
  return { applied, skipped };
}
