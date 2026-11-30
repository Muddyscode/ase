// @ts-check
/**
 * Shared ESLint preset. Every package calls `layer("<its layer>")` from its
 * own eslint.config.js, so the architecture rules live in exactly one place.
 *
 * The dependency rule (ADR 0001, section 2.2): dependencies point inward.
 *   domain       imports nothing internal
 *   application  imports domain
 *   adapters     imports application and domain
 *   contracts    imports nothing internal
 *   ui           imports nothing internal
 *   config       imports nothing internal
 *   app          (apps/*) imports anything
 */
import { builtinModules } from "node:module";
import js from "@eslint/js";
import { defineConfig, globalIgnores } from "eslint/config";
import tseslint from "typescript-eslint";

/** @typedef {"domain" | "application" | "adapters" | "contracts" | "ui" | "config" | "app"} Layer */

/** @type {Record<Layer, readonly string[] | null>} null means no restriction. */
const ALLOWED_INTERNAL = {
  domain: [],
  application: ["domain"],
  adapters: ["application", "domain"],
  contracts: [],
  ui: [],
  config: [],
  app: null,
};

const PACKAGE_DIRS = ["domain", "application", "adapters", "contracts", "ui", "config"];
const APP_DIRS = ["api", "worker", "mcp", "web"];

/**
 * Catches reaching into another package by relative path, for example
 * "../../adapters/src/index" or "../../../packages/domain". Packages must be
 * imported by their @ase/* name so pnpm and the rule above can see them.
 */
const RELATIVE_ESCAPE = `^(?:\\.\\./){2,}(?:.*/)?(?:packages|apps|${[...PACKAGE_DIRS, ...APP_DIRS].join("|")})(?:/|$)`;

const NODE_BUILTINS = ["node:*", ...builtinModules.filter((m) => !m.startsWith("_"))];

/** Tooling config files (eslint.config.js, vitest.config.js) may import the shared presets. */
const TOOLING_FILES = ["*.config.js", "*.config.mjs", "*.config.ts"];

/**
 * @param {Layer} name
 * @param {boolean} toolingFile true for a package's own tool config files
 */
function restrictedImportPatterns(name, toolingFile) {
  /** @type {Array<{ group?: string[]; regex?: string; message: string }>} */
  const patterns = [];
  const layerAllowed = ALLOWED_INTERNAL[name];
  const allowed =
    layerAllowed === null || !toolingFile ? layerAllowed : [...layerAllowed, "config"];

  if (allowed !== null) {
    const allowedText =
      allowed.length === 0 ? "nothing internal" : allowed.map((a) => `@ase/${a}`).join(" and ");
    patterns.push({
      group: ["@ase/*", ...allowed.map((a) => `!@ase/${a}`)],
      message: `Layer "${name}" may import ${allowedText}. Dependencies point inward (ADR 0001).`,
    });
  }

  patterns.push({
    regex: RELATIVE_ESCAPE,
    message: "Import other packages by their @ase/* name, never by relative path (ADR 0001).",
  });

  if (name === "domain") {
    patterns.push({
      group: NODE_BUILTINS,
      message: "domain is pure TypeScript: no I/O and no Node built-ins (ADR 0001).",
    });
  }

  return patterns;
}

/**
 * Build the ESLint config for one architecture layer.
 * @param {Layer} name
 */
export function layer(name) {
  return defineConfig(
    globalIgnores([
      "**/node_modules/",
      "**/dist/",
      "**/.next/",
      "**/.turbo/",
      "**/coverage/",
      "**/next-env.d.ts",
    ]),
    js.configs.recommended,
    tseslint.configs.recommended,
    {
      files: ["**/*.{ts,tsx,js,mjs}"],
      rules: {
        "no-restricted-imports": ["error", { patterns: restrictedImportPatterns(name, false) }],
        "@typescript-eslint/no-explicit-any": "error",
      },
    },
    {
      files: TOOLING_FILES,
      rules: {
        "no-restricted-imports": ["error", { patterns: restrictedImportPatterns(name, true) }],
      },
    },
  );
}
