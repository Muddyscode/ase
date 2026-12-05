/** Database over postgres.js, for ase-dev and production (ADR 0006, 2.7). */
import postgres from "postgres";
import type { Database, Sql } from "./sql";

type Client = postgres.Sql | postgres.TransactionSql;

function wrap(client: Client): Sql {
  return {
    async query<T extends object>(text: string, params: readonly unknown[] = []) {
      // postgres.js types parameters narrowly; ours are strings, numbers and
      // null, always passed as parameters.
      const rows = await client.unsafe(text, params as postgres.ParameterOrJSON<never>[]);
      return rows as unknown as T[];
    },
  };
}

/**
 * Connects through the Supabase transaction pooler as ase_app.
 * prepare: false, because the pooler cannot keep prepared statements
 * between transactions; max: 1, one connection per serverless instance.
 */
export function postgresDatabase(url: string): Database & { end(): Promise<void> } {
  const sql = postgres(url, { prepare: false, max: 1, onnotice: () => undefined });
  return {
    ...wrap(sql),
    async transaction<T>(fn: (tx: Sql) => Promise<T>): Promise<T> {
      return (await sql.begin((tx) => fn(wrap(tx)))) as T;
    },
    end: () => sql.end(),
  };
}
