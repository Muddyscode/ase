/**
 * An in-process Postgres for tests (ADR 0005, section 2.8), set up the way
 * Supabase would be, with every migration applied.
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { PGlite, type Transaction } from "@electric-sql/pglite";
import { loadMigrations, migrate, type SqlTarget } from "../migrate";

export const MIGRATIONS_DIR = fileURLToPath(new URL("../../../../db/migrations", import.meta.url));

/** What Supabase provides before our migrations run. A stand-in, not a copy. Shared with CI. */
const SUPABASE_STANDIN = readFileSync(
  fileURLToPath(new URL("./supabase-standin.sql", import.meta.url)),
  "utf8",
);

function wrap(db: PGlite | Transaction): SqlTarget {
  return {
    async exec(sql) {
      await db.exec(sql);
    },
    async rows<T extends object>(sql: string, params: readonly unknown[] = []) {
      return (await db.query<T>(sql, [...params])).rows;
    },
    async transaction(fn) {
      if (!(db instanceof PGlite)) throw new Error("nested transactions are not used");
      return db.transaction((tx) => fn(wrap(tx)));
    },
  };
}

export const pgliteTarget = (db: PGlite): SqlTarget => wrap(db);

export interface FreshDatabaseOptions {
  /**
   * Mandates that don't say otherwise may pay at night. Tests that run on
   * the real clock ask for this, so a run between 22:00 and 06:00 Lagos
   * doesn't send their payments to a person (ADR 0016 rule 13). Only the
   * test database changes: in production a mandate may pay at night only
   * when it says so.
   */
  readonly nightPayments?: boolean;
}

export async function freshDatabase(options: FreshDatabaseOptions = {}): Promise<PGlite> {
  const db = await PGlite.create();
  await db.exec(SUPABASE_STANDIN);
  await migrate(pgliteTarget(db), await loadMigrations(MIGRATIONS_DIR));
  if (options.nightPayments === true) {
    await db.exec("alter table public.mandates alter column allow_night set default true");
  }
  return db;
}

/** Who is asking. */
export type Actor =
  | { readonly kind: "member"; readonly userId: string }
  | { readonly kind: "app"; readonly workspaceId: string | null }
  | { readonly kind: "anon" };

/**
 * Run `fn` in a transaction as the actor, the way each would really
 * connect: a member through Supabase Auth, the API as ase_app with one
 * workspace set, or anonymous. Rolled back afterwards unless `commit`.
 */
export async function as<T>(
  db: PGlite,
  actor: Actor,
  fn: (tx: Transaction) => Promise<T>,
  commit = false,
): Promise<T> {
  let result: T | undefined;
  const rollback = new Error("rollback");
  try {
    await db.transaction(async (tx) => {
      if (actor.kind === "member") {
        await tx.query("select set_config('request.jwt.claim.sub', $1, true)", [actor.userId]);
        await tx.exec("set local role authenticated");
      } else if (actor.kind === "app") {
        if (actor.workspaceId !== null) {
          await tx.query("select set_config('app.workspace_id', $1, true)", [actor.workspaceId]);
        }
        await tx.exec("set local role ase_app");
      } else {
        await tx.exec("set local role anon");
      }
      result = await fn(tx);
      if (!commit) throw rollback;
    });
  } catch (error) {
    if (error !== rollback) throw error;
  }
  return result as T;
}
