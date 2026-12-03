// @ts-check
import preset from "@ase/config/vitest";
import { mergeConfig } from "vitest/config";

// Next.js keeps code in app/, not src/, so widen the shared include.
export default mergeConfig(preset, {
  test: { include: ["app/**/*.test.{ts,tsx}"] },
});
