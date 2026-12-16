"use client";

import { useEffect } from "react";

/**
 * Sections rise 16 px and fade in as they enter the viewport. Marks the page
 * with data-reveal so the CSS only hides content once this script is running;
 * without JavaScript, or with reduced motion, everything is simply shown.
 */
export function Reveal() {
  useEffect(() => {
    if (matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    const root = document.documentElement;
    root.dataset["reveal"] = "on";
    const io = new IntersectionObserver(
      (entries) => {
        for (const e of entries) {
          if (!e.isIntersecting) continue;
          e.target.classList.add("is-in");
          io.unobserve(e.target);
        }
      },
      { rootMargin: "0px 0px -10% 0px", threshold: 0.08 },
    );
    document.querySelectorAll(".rise").forEach((el) => io.observe(el));
    return () => {
      io.disconnect();
      delete root.dataset["reveal"];
    };
  }, []);
  return null;
}
