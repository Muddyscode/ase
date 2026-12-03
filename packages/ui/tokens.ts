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
} as const;

/** Two families only (owner decision, 2026-12-03): no display serif. */
export const fonts = {
  /** Headings and interface. */
  interface: "Geist Sans",
  /** Records: amounts, rates and hashes. */
  records: "Geist Mono",
} as const;

export type ColorToken = keyof typeof colors;
export type FontToken = keyof typeof fonts;
