import { readFileSync } from "node:fs";
import { colors } from "@ase/ui";
import { describe, expect, it } from "vitest";

const css = readFileSync(new URL("../globals.css", import.meta.url), "utf8").toLowerCase();

describe("globals.css mirrors the design tokens", () => {
  const used = [
    "adireIndigo",
    "nightIndigo",
    "bone",
    "ash",
    "sealVermilion",
    "brass",
    "brassInk",
    "kolaGold",
    "waitIndigo",
    "clayRed",
    "duskIndigo",
    "duskEmber",
  ] as const;

  it.each(used)("uses %s exactly", (name) => {
    expect(css).toContain(colors[name].toLowerCase());
  });
});
