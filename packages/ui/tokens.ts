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
  /** Settled state only. */
  settledGreen: "#5E9C76",
} as const;

export const fonts = {
  /** Display. */
  display: "Instrument Serif",
  /** Interface. */
  interface: "Geist Sans",
  /** Records: amounts, rates and hashes. */
  records: "Geist Mono",
} as const;

export type ColorToken = keyof typeof colors;
export type FontToken = keyof typeof fonts;
