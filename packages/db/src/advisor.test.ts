/**
 * Migration 0011: Supabase's rls_auto_enable() helper must not be callable
 * from outside. The function only exists on Supabase, so this test creates
 * a stand-in and runs the migration's SQL against it.
 */
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import type { PGlite } from "@electric-sql/pglite";
import { beforeAll, describe, expect, it } from "vitest";
import { freshDatabase } from "./test-support/pglite";

const MIGRATION = fileURLToPath(
  new URL("../../../db/migrations/0011_lock_rls_auto_enable.sql", import.meta.url),
);

let db: PGlite;
let sql: string;

beforeAll(async () => {
  db = await freshDatabase();
  sql = await readFile(MIGRATION, "utf8");
});

const canExecute = async (role: string) =>
  (
    await db.query<{ ok: boolean }>(
      "select has_function_privilege($1, 'public.rls_auto_enable()', 'execute') as ok",
      [role],
    )
  ).rows[0]?.ok;

describe("0011_lock_rls_auto_enable", () => {
  it("does nothing where the function does not exist (local, CI)", async () => {
    await expect(db.exec(sql)).resolves.toBeDefined();
  });

  it("revokes EXECUTE from anon, authenticated and public where it does", async () => {
    await db.exec(`
      create function public.rls_auto_enable() returns event_trigger
      language plpgsql security definer as $$ begin end $$;
      grant execute on function public.rls_auto_enable() to anon, authenticated;
    `);
    expect(await canExecute("anon")).toBe(true);
    await db.exec(sql);
    expect(await canExecute("anon")).toBe(false);
    expect(await canExecute("authenticated")).toBe(false);
    expect(await canExecute("ase_app")).toBe(false);
  });
});
