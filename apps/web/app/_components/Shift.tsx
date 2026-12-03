"use client";

import { useEffect, useRef, useState } from "react";
import { typedText, typingDuration } from "../_lib/motion";
import { Seal } from "./Seal";

const MANDATE = "Keep our infrastructure paid. Up to $400 a month. Ask me above $100.";
const MS_PER_CHAR = 32;
const PAUSE_BEFORE_SEAL_MS = 280;

type Phase = "idle" | "typing" | "sealed";

/**
 * The shift: a mandate types itself on bone, then the seal closes and the
 * line reads "Àṣẹ granted." Starts when the paper is half in view. With
 * reduced motion, everything is shown at once, already sealed.
 */
export function Shift() {
  const paperRef = useRef<HTMLDivElement>(null);
  const [phase, setPhase] = useState<Phase>("idle");
  const [shown, setShown] = useState("");

  useEffect(() => {
    const paper = paperRef.current;
    if (paper === null) return;

    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
      setShown(MANDATE);
      setPhase("sealed");
      return;
    }

    let frame = 0;
    let sealTimer = 0;
    const observer = new IntersectionObserver(
      ([entry]) => {
        if (entry === undefined || !entry.isIntersecting) return;
        observer.disconnect();
        setPhase("typing");
        const start = performance.now();
        const total = typingDuration(MANDATE, MS_PER_CHAR);
        const tick = (now: number) => {
          const elapsed = now - start;
          setShown(typedText(MANDATE, elapsed, MS_PER_CHAR));
          if (elapsed < total) {
            frame = requestAnimationFrame(tick);
          } else {
            sealTimer = window.setTimeout(() => setPhase("sealed"), PAUSE_BEFORE_SEAL_MS);
          }
        };
        frame = requestAnimationFrame(tick);
      },
      { threshold: 0.5 },
    );
    observer.observe(paper);

    return () => {
      observer.disconnect();
      cancelAnimationFrame(frame);
      window.clearTimeout(sealTimer);
    };
  }, []);

  const sealed = phase === "sealed";

  return (
    <section className="section shift" id="shift" data-phase={phase}>
      <div className="wrap shift-grid">
        <div className="stack">
          <h2>Authority, granted once.</h2>
          <p className="lede">
            Write the mandate in plain words. Àṣẹ checks every purchase against it, and only the
            exceptions come back to you.
          </p>
          <div className="paper mandate" ref={paperRef} aria-label={MANDATE} role="img">
            <p aria-hidden="true">
              {shown}
              <span className="caret" />
            </p>
          </div>
          <p className="granted" aria-live="polite">
            {sealed ? "Àṣẹ granted." : " "}
          </p>
        </div>
        <div className="shift-art">
          <Seal closed={sealed} hairline />
        </div>
      </div>
    </section>
  );
}
