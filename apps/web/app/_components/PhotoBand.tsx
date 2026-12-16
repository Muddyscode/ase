/**
 * The full-bleed photo band: "Set it once. Sleep." Until a photograph is
 * chosen, an illustrated Lagos night stands in: a skyline, lit windows and the
 * third mainland bridge, drawn in SVG so it follows the theme.
 */
export function PhotoBand({ src }: { src?: string }) {
  return (
    <section className="photo-band" aria-labelledby="photo-band-title">
      {src !== undefined ? (
        <img className="photo-band-img" src={src} alt="" />
      ) : (
        <svg
          className="photo-band-art"
          viewBox="0 0 1440 560"
          preserveAspectRatio="xMidYMax slice"
          aria-hidden="true"
        >
          <defs>
            <linearGradient id="pb-sky" x1="0" y1="0" x2="0" y2="1">
              <stop offset="0" stopColor="#5b6cff" stopOpacity="0.05" />
              <stop offset="0.55" stopColor="#5b6cff" stopOpacity="0.32" />
              <stop offset="1" stopColor="#f08a5d" stopOpacity="0.5" />
            </linearGradient>
          </defs>
          <rect width="1440" height="560" fill="url(#pb-sky)" />
          <g className="pb-city">
            {[
              [40, 300, 90],
              [140, 250, 70],
              [220, 330, 110],
              [340, 200, 80],
              [430, 280, 60],
              [500, 160, 100],
              [610, 260, 70],
              [690, 220, 90],
              [790, 300, 120],
              [920, 180, 70],
              [1000, 240, 110],
              [1120, 210, 80],
              [1210, 290, 100],
              [1320, 230, 90],
            ].map(([x, y, w]) => (
              <rect key={`${x}`} x={x} y={y} width={w} height={560 - (y ?? 0)} />
            ))}
          </g>
          <g className="pb-windows">
            {Array.from({ length: 90 }, (_, i) => {
              const x = 60 + ((i * 157) % 1340);
              const y = 230 + ((i * 89) % 230);
              return (
                <rect
                  key={i}
                  x={x}
                  y={y}
                  width="6"
                  height="9"
                  style={{ ["--w" as string]: (i % 7) * 0.6 }}
                />
              );
            })}
          </g>
          <path className="pb-bridge" d="M0 470 C 360 430, 1080 430, 1440 470" />
          <path className="pb-water" d="M0 500 H1440 V560 H0 Z" />
        </svg>
      )}
      <div className="photo-band-copy wrap">
        <h2 id="photo-band-title">Set it once. Sleep.</h2>
        <p className="lede">The mandate keeps working at 2 am. You read one summary at 7.</p>
      </div>
    </section>
  );
}
