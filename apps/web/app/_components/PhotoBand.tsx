/** A photograph for the band, with the credit its licence asks for. */
export interface BandPhoto {
  src: string;
  srcSet?: string;
  width: number;
  height: number;
  alt: string;
  /** Where the photo lives, so a reader can see its author and licence. */
  page: string;
  author: string;
  licence: { name: string; url: string };
}

/**
 * Third Mainland Bridge at night, seen over the Lagos mainland: the bridge's
 * lights curve across the lagoon in the same gold the product uses for "paid".
 * Photo by S.aderogba on Wikimedia Commons (Wiki Loves Monuments 2019),
 * CC BY-SA 4.0. The credit shows on the band itself.
 */
export const THIRD_MAINLAND_BRIDGE: BandPhoto = {
  src: "https://upload.wikimedia.org/wikipedia/commons/thumb/e/e0/Third-mainland-bridge-at-night.jpg/1920px-Third-mainland-bridge-at-night.jpg",
  srcSet: [960, 1920]
    .map(
      (w) =>
        `https://upload.wikimedia.org/wikipedia/commons/thumb/e/e0/Third-mainland-bridge-at-night.jpg/${w}px-Third-mainland-bridge-at-night.jpg ${w}w`,
    )
    .join(", "),
  width: 1920,
  height: 1280,
  alt: "Third Mainland Bridge in Lagos at night, its lights curving across the lagoon above the sleeping city",
  page: "https://commons.wikimedia.org/wiki/File:Third-mainland-bridge-at-night.jpg",
  author: "S.aderogba",
  licence: { name: "CC BY-SA 4.0", url: "https://creativecommons.org/licenses/by-sa/4.0/" },
};

/**
 * The full-bleed photo band: "Set it once. Sleep." With no photograph, an
 * illustrated Lagos night stands in: a skyline, lit windows and a bridge,
 * drawn in SVG.
 */
export function PhotoBand({ photo }: { photo?: BandPhoto }) {
  return (
    <section className="photo-band" aria-labelledby="photo-band-title">
      {photo !== undefined ? (
        <img
          className="photo-band-img"
          src={photo.src}
          srcSet={photo.srcSet}
          sizes="100vw"
          width={photo.width}
          height={photo.height}
          alt={photo.alt}
          loading="lazy"
          decoding="async"
        />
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
      {photo !== undefined ? (
        <p className="photo-band-credit">
          Photo: <a href={photo.page}>{photo.author}</a>, Wikimedia Commons,{" "}
          <a href={photo.licence.url}>{photo.licence.name}</a>
        </p>
      ) : null}
    </section>
  );
}
