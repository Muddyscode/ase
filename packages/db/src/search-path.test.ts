/**
 * Every function we write pins its search_path (Supabase's linter, rule
 * 0011). Without it, a caller who can create objects earlier in the path
 * could make a trigger call their function instead of ours. This found
 * app.cards_closed_is_final in 0013, which 0014 fixes.
 */
import { afterAll, beforeAll, expect, it } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import { freshDatabase } from "./test-support/pglite";

let db: PGlite;
beforeAll(async () => {
  db = await freshDatabase();
});
afterAll(async () => {
  await db.close();
});

it("every function in the app schema sets search_path", async () => {
  const { rows } = await db.query<{ name: string }>(
    `select p.proname as name
     from pg_proc p join pg_namespace n on n.oid = p.pronamespace
     where n.nspname = 'app'
       and not exists (
         select 1 from unnest(coalesce(p.proconfig, '{}')) c where c like 'search_path=%'
       )
     order by 1`,
  );
  expect(rows.map((r) => r.name)).toEqual([]);
});
