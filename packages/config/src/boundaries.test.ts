/**
 * Proof that the dependency rule is enforced (ADR 0001, section 2.3).
 *
 * Each "violation" fixture is code that breaks the rule. The test runs real
 * ESLint with the real preset over it and asserts ESLint reports an error.
 * Each "legal" fixture must pass, so the rule is not just "block everything".
 * If someone weakens the preset, these tests go red in CI.
 */
import { ESLint } from "eslint";
import { describe, expect, it } from "vitest";
import { layer, type Layer } from "../eslint.js";

const linters = new Map<Layer, ESLint>();

function linterFor(name: Layer): ESLint {
  let linter = linters.get(name);
  if (linter === undefined) {
    linter = new ESLint({ overrideConfigFile: true, overrideConfig: layer(name) });
    linters.set(name, linter);
  }
  return linter;
}

async function restrictedImportErrors(
  name: Layer,
  code: string,
  filePath = "src/sub/fixture.ts",
): Promise<number> {
  const results = await linterFor(name).lintText(code, { filePath });
  return results
    .flatMap((r) => r.messages)
    .filter((m) => m.ruleId === "no-restricted-imports" && m.severity === 2).length;
}

const violations: Array<[Layer, string]> = [
  ["domain", 'import { x } from "@ase/application";'],
  ["domain", 'import { x } from "@ase/adapters";'],
  ["domain", 'import type { X } from "@ase/contracts";'],
  ["domain", 'import { readFileSync } from "node:fs";'],
  ["domain", 'import { readFileSync } from "fs";'],
  ["domain", 'import { x } from "../../../adapters/src/index";'],
  ["domain", 'import { x } from "../../../../packages/application/src/index";'],
  ["application", 'import { x } from "@ase/adapters";'],
  ["application", 'export * from "@ase/adapters";'],
  ["application", 'import { x } from "@ase/contracts";'],
  ["adapters", 'import { x } from "@ase/api";'],
  ["adapters", 'import { x } from "@ase/contracts";'],
  ["contracts", 'import { x } from "@ase/domain";'],
  ["ui", 'import { x } from "@ase/domain";'],
  ["app", 'import { x } from "../../../packages/adapters/src/index";'],
  ["db", 'import { x } from "@ase/domain";'],
  ["domain", 'import { x } from "@ase/db";'],
  ["application", 'import { x } from "@ase/db";'],
  ["adapters", 'import { x } from "@ase/db";'],
];

const legal: Array<[Layer, string]> = [
  ["domain", 'import { x } from "./money";'],
  ["domain", 'import { x } from "../ledger/account";'],
  ["application", 'import { x } from "@ase/domain";'],
  ["adapters", 'import { x } from "@ase/application";\nimport { y } from "@ase/domain";'],
  ["contracts", 'import { z } from "zod";'],
  ["db", 'import postgres from "postgres";\nimport { readFile } from "node:fs/promises";'],
  ["app", 'import { x } from "@ase/adapters";\nimport { y } from "@ase/contracts";'],
];

describe("dependency rule", () => {
  it.each(violations)("blocks %s: %s", async (name, code) => {
    expect(await restrictedImportErrors(name, code)).toBeGreaterThan(0);
  });

  it.each(legal)("allows %s: %s", async (name, code) => {
    expect(await restrictedImportErrors(name, code)).toBe(0);
  });

  it("lets a package's own tool config import the shared presets", async () => {
    const code = 'import { layer } from "@ase/config/eslint";';
    expect(await restrictedImportErrors("domain", code, "eslint.config.js")).toBe(0);
  });

  it("does not let source code import @ase/config", async () => {
    expect(
      await restrictedImportErrors("domain", 'import { layer } from "@ase/config/eslint";'),
    ).toBe(1);
  });

  it("still blocks other layers from a tool config file", async () => {
    const code = 'import { x } from "@ase/adapters";';
    expect(await restrictedImportErrors("domain", code, "vitest.config.js")).toBeGreaterThan(0);
  });
});
