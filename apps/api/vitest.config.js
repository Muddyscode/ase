import { defineConfig, mergeConfig } from "vitest/config";
import preset from "@ase/config/vitest";

export default mergeConfig(
  preset,
  defineConfig({
    test: {
      // Six test files each boot an in-process Postgres (about 475 MB each).
      // Run together they starve a CI runner's CPU and a 4 GB laptop's memory
      // (CLAUDE.md, section 2), so one file at a time, as in packages/db.
      fileParallelism: false,
      hookTimeout: 60_000,
    },
  }),
);
