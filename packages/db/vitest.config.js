import { defineConfig, mergeConfig } from "vitest/config";
import preset from "@ase/config/vitest";

export default mergeConfig(
  preset,
  defineConfig({
    test: {
      // Each test file boots its own in-process Postgres; a few seconds is normal.
      testTimeout: 30_000,
      // One in-process Postgres is about 475 MB. One test file at a time keeps
      // the suite inside a 4 GB laptop (CLAUDE.md, section 2).
      fileParallelism: false,
      hookTimeout: 60_000,
    },
  }),
);
