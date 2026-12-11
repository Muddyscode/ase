/**
 * The landing page's globe: an orthographic projection (the earth as seen
 * from far away), drawn as SVG paths. Pure maths, so the server can draw
 * the last frame and tests can check it without a browser.
 */

export interface LonLat {
  readonly lon: number;
  readonly lat: number;
}

export const LAGOS: LonLat = { lon: 3.38, lat: 6.52 };
/** Where the payment goes: a merchant's issuer in New York. Illustrative. */
export const NEW_YORK: LonLat = { lon: -74.0, lat: 40.71 };

const RAD = Math.PI / 180;

export interface View {
  /** The longitude and latitude at the centre of the disc. */
  readonly lon0: number;
  readonly lat0: number;
  /** Radius in SVG units; the disc is centred on (r, r). */
  readonly r: number;
}

/** The view the globe rests in: Lagos just below the centre. */
export const REST: View = { lon0: LAGOS.lon, lat0: 14, r: 200 };

/** Screen position, or null on the far side of the earth. */
export function project(p: LonLat, v: View): { x: number; y: number } | null {
  const lam = (p.lon - v.lon0) * RAD;
  const phi = p.lat * RAD;
  const phi0 = v.lat0 * RAD;
  const cosc = Math.sin(phi0) * Math.sin(phi) + Math.cos(phi0) * Math.cos(phi) * Math.cos(lam);
  if (cosc < 0) return null;
  const x = Math.cos(phi) * Math.sin(lam);
  const y = Math.cos(phi0) * Math.sin(phi) - Math.sin(phi0) * Math.cos(phi) * Math.cos(lam);
  return { x: v.r + v.r * x, y: v.r - v.r * y };
}

const f = (n: number) => n.toFixed(1);

/** One SVG path through the points, broken wherever the line goes behind the earth. */
export function pathThrough(points: readonly LonLat[], v: View): string {
  let d = "";
  let pen = false;
  for (const p of points) {
    const s = project(p, v);
    if (s === null) {
      pen = false;
      continue;
    }
    d += `${pen ? "L" : "M"}${f(s.x)} ${f(s.y)}`;
    pen = true;
  }
  return d;
}

const range = (from: number, to: number, step: number): number[] => {
  const out: number[] = [];
  for (let x = from; x <= to + 1e-9; x += step) out.push(x);
  return out;
};

/** Meridians every 20 degrees and parallels every 20 degrees, as one path. */
export function graticule(v: View): string {
  const lines: LonLat[][] = [];
  for (const lon of range(-180, 160, 20))
    lines.push(range(-80, 80, 5).map((lat) => ({ lon, lat })));
  for (const lat of range(-60, 60, 20))
    lines.push(range(-180, 180, 5).map((lon) => ({ lon, lat })));
  return lines.map((l) => pathThrough(l, v)).join("");
}

/** Points along the shortest route over the earth between a and b (a great circle). */
export function greatCircle(a: LonLat, b: LonLat, steps = 48): LonLat[] {
  const vec = (p: LonLat) => [
    Math.cos(p.lat * RAD) * Math.cos(p.lon * RAD),
    Math.cos(p.lat * RAD) * Math.sin(p.lon * RAD),
    Math.sin(p.lat * RAD),
  ];
  const [ax, ay, az] = vec(a) as [number, number, number];
  const [bx, by, bz] = vec(b) as [number, number, number];
  const omega = Math.acos(Math.min(1, Math.max(-1, ax * bx + ay * by + az * bz)));
  if (omega < 1e-9) return [a, b];
  const out: LonLat[] = [];
  for (let i = 0; i <= steps; i += 1) {
    const t = i / steps;
    const k1 = Math.sin((1 - t) * omega) / Math.sin(omega);
    const k2 = Math.sin(t * omega) / Math.sin(omega);
    const x = k1 * ax + k2 * bx;
    const y = k1 * ay + k2 * by;
    const z = k1 * az + k2 * bz;
    out.push({ lon: Math.atan2(y, x) / RAD, lat: Math.atan2(z, Math.hypot(x, y)) / RAD });
  }
  return out;
}

/** Ease out: fast at first, settling gently, the way a turning globe comes to rest. */
export const easeOut = (t: number): number => 1 - Math.pow(1 - Math.min(1, Math.max(0, t)), 3);

/** The view at time t (0 to 1) of the turn: 150 degrees of spin, ending at REST. */
export function viewAt(t: number): View {
  return { ...REST, lon0: REST.lon0 - 150 * (1 - easeOut(t)) };
}
