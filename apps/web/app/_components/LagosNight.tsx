/** The skyline behind the bridge: x, top and width of each building. */
const CITY: readonly (readonly [number, number, number])[] = [
  [20, 296, 70],
  [100, 248, 58],
  [168, 318, 92],
  [270, 204, 66],
  [346, 284, 60],
  [416, 168, 78],
  [504, 262, 64],
  [578, 226, 84],
  [672, 300, 104],
  [786, 186, 62],
  [858, 244, 92],
  [960, 214, 70],
  [1040, 292, 88],
  [1138, 234, 74],
  [1222, 276, 96],
  [1328, 208, 82],
];

/** A window grid on every building, lit in a fixed scatter so the server and browser agree. */
const WINDOWS = CITY.flatMap(([x, top, w], b) =>
  Array.from({ length: Math.floor((w - 16) / 14) * Math.floor((372 - top) / 22) }, (_, i) => {
    const across = Math.floor((w - 16) / 14);
    const seed = (b * 31 + i * 17) % 23;
    return {
      x: x + 10 + (i % across) * 14,
      y: top + 14 + Math.floor(i / across) * 22,
      lit: seed % 3 === 0,
      delay: (seed % 7) * 0.9,
    };
  }),
).filter((w) => w.lit);

/** Third Mainland Bridge: one long low curve across the lagoon. */
const DECK = "M-20 452 C 300 404, 620 398, 860 424 S 1260 472, 1460 440";
/** Piers under the deck: x, and where the deck passes over it. */
const PIERS: readonly (readonly [number, number])[] = [
  [60, 442],
  [180, 428],
  [300, 418],
  [420, 411],
  [540, 409],
  [660, 410],
  [780, 417],
  [900, 429],
  [1020, 442],
  [1140, 451],
  [1260, 454],
  [1380, 449],
];

/**
 * The full-bleed band: Third Mainland Bridge at night, drawn. Windows go dark
 * and light, traffic crosses the bridge and the lagoon moves, because the
 * city keeps going while the owner sleeps. Always night, in either theme;
 * with reduced motion it is one still frame.
 */
export function LagosNight() {
  return (
    <section className="lagos" aria-labelledby="lagos-title">
      <svg
        className="lagos-art"
        viewBox="0 0 1440 560"
        preserveAspectRatio="xMidYMax slice"
        role="img"
        aria-label="A drawing of Third Mainland Bridge in Lagos at night, with traffic crossing the lagoon and the city lit behind it"
      >
        <defs>
          <linearGradient id="lagos-sky" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0" stopColor="#5b6cff" stopOpacity="0.04" />
            <stop offset="0.5" stopColor="#5b6cff" stopOpacity="0.3" />
            <stop offset="0.72" stopColor="#f08a5d" stopOpacity="0.42" />
          </linearGradient>
        </defs>
        <rect width="1440" height="560" fill="url(#lagos-sky)" />
        <circle className="lagos-moon" cx="1130" cy="96" r="26" />
        <g className="lagos-city">
          {CITY.map(([x, y, w]) => (
            <rect key={x} x={x} y={y} width={w} height={392 - y} />
          ))}
        </g>
        <g className="lagos-windows">
          {WINDOWS.map((w) => (
            <rect
              key={`${w.x}-${w.y}`}
              x={w.x}
              y={w.y}
              width="5"
              height="8"
              style={{ ["--w" as string]: w.delay }}
            />
          ))}
        </g>
        <rect className="lagos-water" y="392" width="1440" height="168" />
        <g className="lagos-glints">
          {[486, 506, 528].map((y, i) => (
            <path key={y} d={`M-80 ${y} H1520`} style={{ ["--w" as string]: i }} />
          ))}
        </g>
        <g className="lagos-piers">
          {PIERS.map(([x, y]) => (
            <path key={x} d={`M${x} ${y} V${y + 46}`} />
          ))}
        </g>
        <path className="lagos-deck" d={DECK} />
        <path className="lagos-lamps" d={DECK} transform="translate(0 -13)" />
        <path className="lagos-cars" d={DECK} transform="translate(0 -4)" />
        <path className="lagos-cars lagos-cars--back" d={DECK} transform="translate(0 -1)" />
      </svg>
      <div className="lagos-copy wrap">
        <h2 id="lagos-title">Go to bed. Àṣẹ will pay.</h2>
        <p className="lede">The mandate keeps working at 2 am. The receipts are there at 7.</p>
      </div>
    </section>
  );
}
