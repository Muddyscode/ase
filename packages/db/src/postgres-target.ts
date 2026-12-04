/** SqlTarget over postgres.js, for the real database (ase-dev). */
import type { Sql, TransactionSql } from "postgres";
import type { SqlTarget } from "./migrate";

function wrap(sql: Sql | TransactionSql): SqlTarget {
  return {
    async exec(text) {
      // simple(): the simple query protocol, which allows many statements.
      await sql.unsafe(text).simple();
    },
    async rows<T extends object>(text: string, params: readonly unknown[] = []) {
      // postgres.js types its parameters narrowly; values here are strings
      // and numbers built by the runner, never user input.
      const result = await sql.unsafe(text, params as never[]);
      return result as unknown as T[];
    },
    async transaction(fn) {
      const result = await (sql as Sql).begin((tx) => fn(wrap(tx)));
      return result as Awaited<ReturnType<typeof fn>>;
    },
  };
}

export const postgresTarget = (sql: Sql): SqlTarget => wrap(sql);
