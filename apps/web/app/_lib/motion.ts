/**
 * Pure motion helpers, kept out of the components so they can be tested
 * without a browser.
 */

/** The first characters of `text` that should be visible `elapsedMs` into typing. */
export function typedText(text: string, elapsedMs: number, msPerChar: number): string {
  if (msPerChar <= 0 || elapsedMs <= 0) return elapsedMs > 0 ? text : "";
  const count = Math.min(text.length, Math.floor(elapsedMs / msPerChar));
  return text.slice(0, count);
}

/** How long typing `text` takes, in milliseconds. */
export function typingDuration(text: string, msPerChar: number): number {
  return text.length * Math.max(0, msPerChar);
}

/**
 * One frame of drag momentum: the velocity (px per ms) after `frameMs`,
 * decaying by `friction` per 16 ms frame. Returns 0 once it is too slow to see.
 */
export function decayVelocity(velocity: number, frameMs: number, friction = 0.92): number {
  const next = velocity * Math.pow(friction, frameMs / 16);
  return Math.abs(next) < 0.02 ? 0 : next;
}
