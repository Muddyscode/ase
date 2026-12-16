/**
 * Àṣẹ design tokens (blueprint section 6).
 * Quiet indigo and bone until a decision happens; then one vermilion seal.
 * Rule: vermilion never decorates. It marks decisions only.
 */
export const colors = {
  /** Base background. */
  adireIndigo: "#0D1230",
  /** Raised surfaces. */
  nightIndigo: "#161D45",
  /** Text on indigo; mandates and receipts printed on bone. */
  bone: "#EEE7D8",
  /** Secondary text, rules. */
  ash: "#8B91AB",
  /** Decisions only. */
  sealVermilion: "#D7391F",
  /** Money amounts and FX rates. */
  brass: "#B98A3E",
  /** Money amounts printed on bone paper, where brass is too faint to read. */
  brassInk: "#7E5A1E",
  /** Settled state only. */
  settledGreen: "#5E9C76",
  /** Status on the site: paid. Always with a tick and the word, never alone. */
  kolaGold: "#E8B04A",
  /** Status on the site: waited for a person. Always with a clock and the word. */
  waitIndigo: "#2E3A8C",
  /** Status on the site: blocked. Always with a bar and the word. */
  clayRed: "#D9553F",
  /** The dusk glow's two ends: rises from a corner, never a centred gradient. */
  duskIndigo: "#5B6CFF",
  duskEmber: "#F08A5D",
} as const;

/** Two families only, no display serif (owner decisions, 2026-12-03 and 2026-12-16). */
export const fonts = {
  /** Headings and interface. */
  interface: "Inter",
  /** Records: amounts, rates and hashes. */
  records: "Geist Mono",
} as const;

export type ColorToken = keyof typeof colors;
export type FontToken = keyof typeof fonts;
