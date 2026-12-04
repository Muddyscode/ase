/**
 * Pure motion helpers, kept out of the components so they can be tested
 * without a browser.
 */

/**
 * One frame of drag momentum: the velocity (px per ms) after `frameMs`,
 * decaying by `friction` per 16 ms frame. Returns 0 once it is too slow to see.
 */
export function decayVelocity(velocity: number, frameMs: number, friction = 0.92): number {
  const next = velocity * Math.pow(friction, frameMs / 16);
  return Math.abs(next) < 0.02 ? 0 : next;
}
