/**
 * The adapters' Database over PGlite, connected the way production is: as
 * ase_app, with no BYPASSRLS. Every query runs in its own transaction with
 * `set local role ase_app`, so a test can never see more than the API could.
 */
import type { Database, Sql } from "@ase/adapters";
import type { PGlite, Transaction } from "@electric-sql/pglite";

const wrap = (tx: Transaction): Sql => ({
  async query<T extends object>(text: string, params: readonly unknown[] = []) {
    return (await tx.query<T>(text, [...params])).rows;
  },
});

export function pgliteDatabase(db: PGlite): Database {
  const transaction = <T>(fn: (tx: Sql) => Promise<T>): Promise<T> =>
    db.transaction(async (tx) => {
      await tx.exec("set local role ase_app");
      return fn(wrap(tx));
    });
  return {
    query: (text, params) => transaction((tx) => tx.query(text, params)),
    transaction,
  };
}
