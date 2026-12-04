import { PGlite } from "@electric-sql/pglite";
import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  checksum,
  loadMigrations,
  migrate,
  MigrationChangedError,
  type Migration,
} from "./migrate";
import { freshDatabase, MIGRATIONS_DIR, pgliteTarget } from "./test-support/pglite";

const m = (name: string, sql: string): Migration => ({ name, sql, checksum: checksum(sql) });

describe("migrate", () => {
  it("applies the repo's migrations, and a second run changes nothing", async () => {
    const db = await freshDatabase();
    const all = await loadMigrations(MIGRATIONS_DIR);
    const again = await migrate(pgliteTarget(db), all);
    expect(again.applied).toEqual([]);
    expect(again.skipped).toEqual(all.map((x) => x.name));
  });

  it("keeps its own bookkeeping table away from the Data API roles", async () => {
    const db = await freshDatabase();
    const { rows } = await db.query<{ role: string; any: boolean; rls: boolean }>(
      `select r as role,
         has_table_privilege(r, 'public.schema_migrations', 'select, insert, update, delete') as any,
         (select relrowsecurity from pg_class where oid = 'public.schema_migrations'::regclass) as rls
       from unnest(array['anon', 'authenticated', 'ase_app']) as r`,
    );
    expect(rows).toEqual([
      { role: "anon", any: false, rls: true },
      { role: "authenticated", any: false, rls: true },
      { role: "ase_app", any: false, rls: true },
    ]);
  });

  it("refuses a migration that changed after it was applied", async () => {
    const db = await PGlite.create();
    await migrate(pgliteTarget(db), [m("0001_a.sql", "create table a (x int);")]);
    await expect(
      migrate(pgliteTarget(db), [m("0001_a.sql", "create table a (x bigint);")]),
    ).rejects.toThrow(MigrationChangedError);
  });

  it("rolls back a failing migration completely, and records nothing", async () => {
    const db = await PGlite.create();
    await expect(
      migrate(pgliteTarget(db), [m("0001_a.sql", "create table a (x int); select 1/0;")]),
    ).rejects.toThrow(/division by zero/);
    const r = await db.query<{ t: string | null; n: number }>(
      "select to_regclass('public.a')::text as t, (select count(*)::int from schema_migrations) as n",
    );
    expect(r.rows[0]).toEqual({ t: null, n: 0 });
  });

  it("gives Windows (CRLF) and Linux (LF) checkouts the same checksum", () => {
    expect(checksum("select 1;\r\nselect 2;\r\n")).toBe(checksum("select 1;\nselect 2;\n"));
  });

  it("loads in filename order and refuses bad names and duplicate numbers", async () => {
    const dir = await mkdtemp(join(tmpdir(), "ase-mig-"));
    await writeFile(join(dir, "0002_b.sql"), "select 2;");
    await writeFile(join(dir, "0001_a.sql"), "select 1;");
    expect((await loadMigrations(dir)).map((x) => x.name)).toEqual(["0001_a.sql", "0002_b.sql"]);
    await writeFile(join(dir, "0002_c.sql"), "select 3;");
    await expect(loadMigrations(dir)).rejects.toThrow(/share a number/);
    await writeFile(join(dir, "3_bad.sql"), "select 3;");
    await expect(loadMigrations(dir)).rejects.toThrow(/not NNNN_name/);
  });
});
