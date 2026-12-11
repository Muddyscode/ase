"use client";

import { useEffect, useRef, useState } from "react";
import {
  LAGOS,
  NEW_YORK,
  REST,
  graticule,
  greatCircle,
  pathThrough,
  project,
  viewAt,
} from "../_lib/globe";

const TURN_MS = 2600;
/** Wait for the preloader's curtain before turning. */
const START_DELAY_MS = 700;

type Phase = "rest" | "turning" | "drawing";

const ROUTE = greatCircle(LAGOS, NEW_YORK);
const LINES_AT_REST = graticule(REST);
const ROUTE_AT_REST = pathThrough(ROUTE, REST);
const lagos = project(LAGOS, REST) ?? { x: REST.r, y: REST.r };
const newYork = project(NEW_YORK, REST) ?? { x: REST.r, y: REST.r };

/**
 * The globe turns, comes to rest on Lagos, then draws the path a payment
 * takes. The server renders the resting frame, which is also what people
 * with reduced motion (or no JavaScript) see. In brass, never vermilion:
 * this is money moving, not a decision.
 */
export function Globe() {
  const lines = useRef<SVGPathElement>(null);
  const [phase, setPhase] = useState<Phase>("rest");

  useEffect(() => {
    if (matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    const path = lines.current;
    if (path === null) return;
    let frame = 0;
    let start = 0;
    const draw = (now: number) => {
      if (start === 0) start = now;
      const t = (now - start) / TURN_MS;
      path.setAttribute("d", graticule(viewAt(t)));
      if (t < 1) frame = requestAnimationFrame(draw);
      else setPhase("drawing");
    };
    // Turned away from Lagos before the first visible paint, then off it goes.
    path.setAttribute("d", graticule(viewAt(0)));
    setPhase("turning");
    const timer = setTimeout(() => {
      frame = requestAnimationFrame(draw);
    }, START_DELAY_MS);
    return () => {
      clearTimeout(timer);
      cancelAnimationFrame(frame);
    };
  }, []);

  return (
    <figure className="globe" data-phase={phase}>
      <svg
        viewBox={`-8 -8 ${REST.r * 2 + 16} ${REST.r * 2 + 16}`}
        role="img"
        aria-label="A globe turns and comes to rest on Lagos, then draws the path of a payment to New York."
      >
        <circle className="globe-disc" cx={REST.r} cy={REST.r} r={REST.r} />
        <path ref={lines} className="globe-lines" d={LINES_AT_REST} />
        <path className="globe-route" d={ROUTE_AT_REST} pathLength={1} />
        <g className="globe-marks">
          <circle className="globe-city" cx={newYork.x} cy={newYork.y} r={4} />
          <text className="globe-label" x={newYork.x + 10} y={newYork.y - 8}>
            New York
          </text>
          <circle className="globe-home-ring" cx={lagos.x} cy={lagos.y} r={11} />
          <circle className="globe-home" cx={lagos.x} cy={lagos.y} r={4.5} />
          <text className="globe-label" x={lagos.x + 16} y={lagos.y + 5}>
            Lagos
          </text>
        </g>
      </svg>
    </figure>
  );
}
