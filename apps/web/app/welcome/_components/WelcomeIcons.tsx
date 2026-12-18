/**
 * Line drawings for onboarding. SVG only, 1.5 px stroke on a 24 px grid
 * (design system, icons). Each has a part marked `.draw` that traces itself
 * in when its choice is picked; welcome.css runs that.
 */
const common = {
  viewBox: "0 0 24 24",
  fill: "none",
  stroke: "currentColor",
  strokeWidth: 1.5,
  strokeLinecap: "round",
  strokeLinejoin: "round",
  "aria-hidden": true,
  focusable: false,
} as const;

/** A founder: runway as a line that climbs. */
export function FounderIcon() {
  return (
    <svg {...common} className="wl-icon">
      <path d="M3 20h18" />
      <path className="draw" pathLength={1} d="M4 16l4.5-4.5 3.5 3L19 7" />
      <path d="M15 7h4v4" />
    </svg>
  );
}

/** A business: a shopfront with an awning. */
export function BusinessIcon() {
  return (
    <svg {...common} className="wl-icon">
      <path d="M4 10v10h16V10" />
      <path
        className="draw"
        pathLength={1}
        d="M3 10l2-6h14l2 6c0 1.4-1.1 2.5-2.5 2.5S16 11.4 16 10c0 1.4-1.8 2.5-4 2.5S8 11.4 8 10c0 1.4-1.1 2.5-2.5 2.5S3 11.4 3 10z"
      />
      <path d="M10 20v-5h4v5" />
    </svg>
  );
}

/** A household: a house with a lit window. */
export function HouseholdIcon() {
  return (
    <svg {...common} className="wl-icon">
      <path className="draw" pathLength={1} d="M3 11l9-7 9 7" />
      <path d="M5 9.5V20h14V9.5" />
      <path d="M10 20v-5h4v5" />
    </svg>
  );
}

/** Ask me every time: a hand raised to ask. */
export function AskIcon() {
  return (
    <svg {...common} className="wl-icon">
      <path className="draw" pathLength={1} d="M4 5h16v11H9l-5 4z" />
      <path d="M12 9v3M12 14.5v.01" />
    </svg>
  );
}

/** Pay within my limits: a gauge that stops short of the end. */
export function LimitIcon() {
  return (
    <svg {...common} className="wl-icon">
      <path d="M4 17a8 8 0 1116 0" />
      <path className="draw" pathLength={1} d="M12 17l4-5" />
      <path d="M18.5 12.5l1.5-.8" />
    </svg>
  );
}

/** Pay routine bills: two arrows going round. */
export function RoutineIcon() {
  return (
    <svg {...common} className="wl-icon">
      <path className="draw" pathLength={1} d="M4 12a8 8 0 0113.7-5.7L20 8.5" />
      <path d="M20 4v4.5h-4.5" />
      <path d="M20 12a8 8 0 01-13.7 5.7L4 15.5" />
      <path d="M4 20v-4.5h4.5" />
    </svg>
  );
}

export function BackIcon() {
  return (
    <svg {...common} width={18} height={18} className="wl-back-icon">
      <path d="M19 12H5M11 6l-6 6 6 6" />
    </svg>
  );
}

export function RemoveIcon() {
  return (
    <svg {...common} width={14} height={14}>
      <path d="M6 6l12 12M18 6L6 18" />
    </svg>
  );
}

/** The tick inside a picked chip; it draws itself in. */
export function Tick() {
  return (
    <svg {...common} width={16} height={16} className="wl-tick">
      <path pathLength={1} d="M5 12.5l4.5 4.5L19 7.5" />
    </svg>
  );
}
