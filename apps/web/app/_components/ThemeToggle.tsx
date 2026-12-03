"use client";

import { MoonIcon, SunIcon } from "./Icons";

export const THEME_KEY = "ase-theme";

/**
 * Flips between dark and light. The current theme lives on <html data-theme>,
 * set before first paint by the script in layout.tsx, so there is no flash.
 * Which icon shows is decided in CSS, so server and client render the same.
 */
export function ThemeToggle() {
  function toggle() {
    const root = document.documentElement;
    const next = root.dataset["theme"] === "light" ? "dark" : "light";
    root.dataset["theme"] = next;
    try {
      localStorage.setItem(THEME_KEY, next);
    } catch {
      // Storage can be blocked (private mode); the theme still changes for this page.
    }
  }

  return (
    <button
      type="button"
      className="theme-toggle"
      onClick={toggle}
      aria-label="Switch colour theme"
    >
      <SunIcon className="icon-sun" />
      <MoonIcon className="icon-moon" />
    </button>
  );
}
