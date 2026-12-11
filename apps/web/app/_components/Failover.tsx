"use client";

import { useEffect, useRef, useState } from "react";

/**
 * 04:30, one payment, two issuers. The first times out, the route switches
 * tracks, and the second pays. Plays once when scrolled into view; with
 * reduced motion it shows the final frame straight away.
 */
export function Failover() {
  const ref = useRef<HTMLElement>(null);
  const [playing, setPlaying] = useState(false);

  useEffect(() => {
    const el = ref.current;
    if (el === null) return;
    if (typeof IntersectionObserver === "undefined") {
      setPlaying(true);
      return;
    }
    const io = new IntersectionObserver(
      (entries) => {
        if (entries.some((e) => e.isIntersecting)) {
          setPlaying(true);
          io.disconnect();
        }
      },
      { threshold: 0.5 },
    );
    io.observe(el);
    return () => io.disconnect();
  }, []);

  return (
    <figure ref={ref} className="failover" data-playing={playing}>
      <svg
        viewBox="0 0 640 220"
        role="img"
        aria-label="At 04:30 a card payment goes to the first issuer, which times out. The route switches to the second issuer, which pays. A receipt is sealed."
      >
        {/* The two tracks. */}
        <path className="track" d="M40 110 H150 L210 60 H430 L490 110 H600" />
        <path className="track" d="M150 110 L210 160 H430 L490 110" />
        <path className="switch" d="M150 110 L190 77" />

        {/* Issuer A: times out. */}
        <g className="issuer issuer--a">
          <rect x="280" y="44" width="80" height="32" rx="16" />
          <text x="320" y="65">
            Issuer A
          </text>
          <text className="issuer-note" x="320" y="30">
            timed out
          </text>
        </g>
        {/* Issuer B: pays. */}
        <g className="issuer issuer--b">
          <rect x="280" y="144" width="80" height="32" rx="16" />
          <text x="320" y="165">
            Issuer B
          </text>
        </g>

        {/* The payment. */}
        <circle className="token token--a" r="6" />
        <circle className="token token--b" r="6" />

        <text className="end-label" x="40" y="140">
          04:30
        </text>
        <text className="end-label" x="600" y="140">
          vercel.com
        </text>

        {/* The receipt, sealed. */}
        <g className="failover-receipt" transform="translate(560 18)">
          <path d="M0 0 H80 V44 L72 40 L64 44 L56 40 L48 44 L40 40 L32 44 L24 40 L16 44 L8 40 L0 44 Z" />
          <circle cx="40" cy="20" r="9" className="failover-seal" />
        </g>
      </svg>
      <figcaption className="muted">
        The first issuer timed out. Paid through the second; the agent never noticed.
      </figcaption>
    </figure>
  );
}
