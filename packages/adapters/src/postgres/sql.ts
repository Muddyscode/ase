/**
 * The little the repositories need from a database: parameterised queries,
 * and transactions. postgres.js implements it in production, PGlite in
 * tests, so the same SQL runs in both. Values always go in as parameters,
 * never into the text.
 */
export interface Sql {
  query<T extends object>(text: string, params?: readonly unknown[]): Promise<T[]>;
}

export interface Database extends Sql {
  transaction<T>(fn: (tx: Sql) => Promise<T>): Promise<T>;
}
