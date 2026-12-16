import type { Outcome } from "../_lib/stories";

/**
 * Status is never colour alone: a glyph (tick, clock, bar) and a word go with
 * it, so it reads in greyscale and to a screen reader (the word is beside it).
 */
export function StatusGlyph({ outcome, className = "" }: { outcome: Outcome; className?: string }) {
  return (
    <svg
      className={`glyph glyph--${outcome} ${className}`}
      width="16"
      height="16"
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.75"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
    >
      <circle cx="8" cy="8" r="6.5" strokeWidth="1.25" />
      {outcome === "sealed" && <path d="M5.2 8.2l1.9 1.9 3.7-3.9" />}
      {outcome === "waited" && <path d="M8 4.8V8l2.1 1.4" />}
      {outcome === "blocked" && <path d="M5 8h6" />}
    </svg>
  );
}
