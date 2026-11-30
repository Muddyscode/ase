/**
 * Proof that the float ban in domain is enforced (ADR 0002, A10).
 *
 * Same approach as the boundary test: real ESLint, real preset, fixture code.
 * Each banned call must raise an error in domain, and the same code must be
 * allowed in other layers (the UI edge formats money; domain never does).
 */
import { ESLint } from "eslint";
import { describe, expect, it } from "vitest";
import { layer, type Layer } from "../eslint.js";

const FLOAT_RULES = new Set(["no-restricted-globals", "no-restricted-properties"]);

async function floatErrors(name: Layer, code: string): Promise<number> {
  const linter = new ESLint({ overrideConfigFile: true, overrideConfig: layer(name) });
  const results = await linter.lintText(code, { filePath: "src/fixture.ts" });
  return results
    .flatMap((r) => r.messages)
    .filter((m) => m.ruleId !== null && FLOAT_RULES.has(m.ruleId) && m.severity === 2).length;
}

const banned = [
  'export const a = parseFloat("1.5");',
  'export const a = Number.parseFloat("1.5");',
  "export const a = Math.round(1.5);",
  "export const a = Math.floor(1.5);",
  "export const a = Math.ceil(1.5);",
  "export const a = (1.5).toFixed(2);",
];

describe("float ban in domain", () => {
  it.each(banned)("blocks in domain: %s", async (code) => {
    expect(await floatErrors("domain", code)).toBe(1);
  });

  it.each(banned)("does not apply outside domain: %s", async (code) => {
    expect(await floatErrors("app", code)).toBe(0);
  });

  it("allows bigint arithmetic in domain", async () => {
    expect(await floatErrors("domain", "export const a = (150050n * 3n) / 2n;")).toBe(0);
  });
});
