/**
 * The adapters' Database over PGlite, twice: as the owner (to seed and read
 * back, bypassing RLS) and as ase_app (what the worker really is). Every
 * ase_app transaction starts with `set local role ase_app`.
 */
import type { Database, Sql } from "@ase/adapters";
import type { PGlite, Transaction } from "@electric-sql/pglite";

const wrap = (tx: Transaction): Sql => ({
  async query<T extends object>(text: string, params: readonly unknown[] = []) {
    return (await tx.query<T>(text, [...params])).rows;
  },
});

function database(db: PGlite, role: string | null): Database {
  const transaction = <T>(fn: (tx: Sql) => Promise<T>): Promise<T> =>
    db.transaction(async (tx) => {
      if (role !== null) await tx.exec(`set local role ${role}`);
      return fn(wrap(tx));
    });
  return { query: (text, params) => transaction((tx) => tx.query(text, params)), transaction };
}

export const ownerDatabase = (db: PGlite): Database => database(db, null);
export const appDatabase = (db: PGlite): Database => database(db, "ase_app");
