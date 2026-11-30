// @ts-check
/** Shared Vitest preset. Each package re-exports it from vitest.config.js. */
import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["src/**/*.test.{ts,tsx}"],
    passWithNoTests: true,
    // The default 5 s is too tight on a slow CPU: the first ESLint start-up in
    // the boundary test alone took 5.5 s on the development laptop.
    testTimeout: 30_000,
  },
});
