"use client";

import { useEffect, useRef } from "react";
import { greatCircle, type LonLat } from "../_lib/globe";
import { decodeLand } from "../_lib/land";
import { formatMinor } from "../_lib/money";
import { StatusGlyph } from "./StatusGlyph";
import { OUTCOME_LABEL, ROUTES, type Outcome, type Route } from "../_lib/stories";

const RAD = Math.PI / 180;

/** How one payment flies, in ms: out along its arc, a pause with its label, then gone. */
const TRAVEL = 1500;
const HOLD = 2600;
const FADE = 800;
const LIFE = TRAVEL + HOLD + FADE;
/** A blocked payment stops partway and turns back into nothing. */
const BLOCK_AT = 0.55;
/** A new payment sets off this often. */
const EVERY = 1250;
const MAX_ARCS = 5;
/** The globe turns slowly east and west over Nigeria, wide enough to read as a spin, so the routes stay in view. */
const SWAY_DEG = 72;
const SWAY_MS = 90_000;
const CENTRE_LON = 8;
const TILT = 18;

type Rgb = readonly [number, number, number];

interface Palette {
  readonly ramp: readonly Rgb[];
  readonly text: Rgb;
  readonly muted: Rgb;
  readonly surface: Rgb;
  readonly bg: Rgb;
  readonly brass: Rgb;
  readonly vermilion: Rgb;
  readonly paid: Rgb;
  readonly wait: Rgb;
  readonly blocked: Rgb;
  readonly sans: string;
  readonly mono: string;
}

interface Arc {
  readonly route: Route;
  readonly points: readonly LonLat[];
  readonly lift: number;
  readonly born: number;
}

function parseColor(raw: string, fallback: Rgb): Rgb {
  const s = raw.trim();
  const hex = /^#([0-9a-f]{6})$/i.exec(s);
  if (hex?.[1] !== undefined) {
    const n = parseInt(hex[1], 16);
    return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
  }
  const rgb = /^rgba?\(\s*(\d+)[\s,]+(\d+)[\s,]+(\d+)/i.exec(s);
  if (rgb !== null) return [Number(rgb[1]), Number(rgb[2]), Number(rgb[3])];
  return fallback;
}

function readPalette(el: HTMLElement): Palette {
  const css = getComputedStyle(document.documentElement);
  const v = (name: string, fallback: Rgb) => parseColor(css.getPropertyValue(name), fallback);
  const text = v("--text", [238, 231, 216]);
  const brass = v("--brass", [185, 138, 62]);
  const vermilion = v("--vermilion", [215, 57, 31]);
  const mono = css.getPropertyValue("--font-geist-mono").trim() || "ui-monospace, monospace";
  return {
    ramp: [vermilion, brass, text],
    text,
    muted: v("--muted", [139, 145, 171]),
    surface: v("--surface", [22, 29, 69]),
    bg: v("--bg", [13, 18, 48]),
    brass,
    vermilion,
    paid: v("--paid", [232, 176, 74]),
    wait: v("--wait", [141, 154, 255]),
    blocked: v("--blocked", [217, 85, 63]),
    sans: getComputedStyle(el).fontFamily,
    mono,
  };
}

const rgba = (c: Rgb, a: number) => `rgba(${c[0]},${c[1]},${c[2]},${a.toFixed(3)})`;
const mix = (a: Rgb, b: Rgb, t: number): Rgb => [
  Math.round(a[0] + (b[0] - a[0]) * t),
  Math.round(a[1] + (b[1] - a[1]) * t),
  Math.round(a[2] + (b[2] - a[2]) * t),
];
const easeInOut = (t: number) => (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2);
const clamp01 = (t: number) => Math.min(1, Math.max(0, t));

function colourFor(o: Outcome, p: Palette): Rgb {
  if (o === "blocked") return p.blocked;
  if (o === "waited") return p.wait;
  return p.paid;
}

/** Angular distance between two places, in degrees. */
function apart(a: LonLat, b: LonLat): number {
  const c =
    Math.sin(a.lat * RAD) * Math.sin(b.lat * RAD) +
    Math.cos(a.lat * RAD) * Math.cos(b.lat * RAD) * Math.cos((a.lon - b.lon) * RAD);
  return Math.acos(Math.min(1, Math.max(-1, c))) / RAD;
}

function makeArc(route: Route, born: number): Arc {
  const d = apart(route.from, route.to);
  return {
    route,
    points: greatCircle(route.from, route.to, Math.max(16, Math.round(d * 1.2))),
    lift: Math.min(0.42, 0.05 + (d / 180) * 0.75),
    born,
  };
}

/**
 * A globe of dots, coloured from vermilion through brass, turning slowly, with
 * sandbox payments moving place to place: paid by the mandate (kola gold),
 * approved by a person (indigo) or blocked (clay red). It can be grabbed and
 * turned; it settles back. With reduced motion it draws one still frame.
 */
export function DotGlobe() {
  const ref = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const canvas = ref.current;
    const ctx = canvas?.getContext("2d");
    if (!canvas || !ctx) return;

    const land = decodeLand();
    const n = land.length;
    const cphi = new Float32Array(n);
    const sphi = new Float32Array(n);
    const clam = new Float32Array(n);
    const slam = new Float32Array(n);
    land.forEach((p, i) => {
      cphi[i] = Math.cos(p.lat * RAD);
      sphi[i] = Math.sin(p.lat * RAD);
      clam[i] = Math.cos(p.lon * RAD);
      slam[i] = Math.sin(p.lon * RAD);
    });

    // Dots are drawn in groups (colour band x brightness), so the canvas changes style 24 times a frame, not 5,000.
    const BANDS = 6;
    const LEVELS = 4;
    const groupX = Array.from({ length: BANDS * LEVELS }, () => new Float32Array(n));
    const groupY = Array.from({ length: BANDS * LEVELS }, () => new Float32Array(n));
    const groupN = new Int32Array(BANDS * LEVELS);

    const still = matchMedia("(prefers-reduced-motion: reduce)").matches;
    canvas.dataset["motion"] = still ? "still" : "live";

    let palette = readPalette(canvas);
    let styles: string[] = [];
    const buildStyles = () => {
      styles = [];
      for (let b = 0; b < BANDS; b += 1) {
        const t = b / (BANDS - 1);
        const [c0, c1, c2] = palette.ramp as [Rgb, Rgb, Rgb];
        const c = t < 0.5 ? mix(c0, c1, t * 2) : mix(c1, c2, (t - 0.5) * 2);
        for (let l = 0; l < LEVELS; l += 1) styles.push(rgba(c, 0.18 + (0.82 * (l + 1)) / LEVELS));
      }
    };
    buildStyles();

    let dpr = 1;
    let W = 0;
    let H = 0;
    const resize = () => {
      dpr = Math.min(2, window.devicePixelRatio || 1);
      W = Math.round(canvas.clientWidth * dpr);
      H = Math.round(canvas.clientHeight * dpr);
      canvas.width = W;
      canvas.height = H;
    };
    resize();

    let lon0 = CENTRE_LON;
    let drag = 0;
    let dragging = false;
    let dragStartX = 0;
    let dragStartOffset = 0;

    let clock = 0;
    let lastSpawn = -EVERY;
    let next = 0;
    let arcs: Arc[] = [];

    const view = () => {
      const R = Math.min(W, H) * 0.38;
      return {
        R,
        cx: W / 2,
        cy: H / 2 + R * 0.04,
        s0: Math.sin(TILT * RAD),
        c0: Math.cos(TILT * RAD),
      };
    };

    /** Screen position of a place lifted `alt` radii above the ground, and whether it is in front. */
    const project = (p: LonLat, alt: number) => {
      const { R, cx, cy, s0, c0 } = view();
      const lam = (p.lon - lon0) * RAD;
      const cp = Math.cos(p.lat * RAD);
      const sp = Math.sin(p.lat * RAD);
      const cl = Math.cos(lam);
      const k = 1 + alt;
      const x = k * cp * Math.sin(lam);
      const y = k * (c0 * sp - s0 * cp * cl);
      const z = k * (s0 * sp + c0 * cp * cl);
      return { x: cx + R * x, y: cy - R * y, z, front: z > 0 || x * x + y * y > 1 };
    };

    const spawn = (at: number) => {
      for (let tries = 0; tries < ROUTES.length; tries += 1) {
        const route = ROUTES[next % ROUTES.length] as Route;
        next += 1;
        if (arcs.some((a) => a.route === route)) continue;
        if (project(route.from, 0).z > 0.25 && project(route.to, 0).z > 0.05) {
          arcs.push(makeArc(route, at));
          return;
        }
      }
    };

    const drawGlobe = () => {
      const { R, cx, cy, s0, c0 } = view();
      const p = palette;

      // A soft glow behind the globe, warm on the west where the ramp starts.
      const glow = ctx.createRadialGradient(cx - R * 0.3, cy - R * 0.1, R * 0.2, cx, cy, R * 1.6);
      glow.addColorStop(0, rgba(p.vermilion, 0.16));
      glow.addColorStop(0.45, rgba(p.brass, 0.07));
      glow.addColorStop(1, rgba(p.bg, 0));
      ctx.fillStyle = glow;
      ctx.fillRect(0, 0, W, H);

      // The sea: a disc slightly lighter than the page, darker at the edge.
      const sea = ctx.createRadialGradient(cx - R * 0.35, cy - R * 0.4, R * 0.1, cx, cy, R);
      sea.addColorStop(0, rgba(p.surface, 0.95));
      sea.addColorStop(1, rgba(p.bg, 0.9));
      ctx.beginPath();
      ctx.arc(cx, cy, R, 0, Math.PI * 2);
      ctx.fillStyle = sea;
      ctx.fill();
      ctx.lineWidth = 1 * dpr;
      ctx.strokeStyle = rgba(p.text, 0.12);
      ctx.stroke();

      groupN.fill(0);
      const cl0 = Math.cos(lon0 * RAD);
      const sl0 = Math.sin(lon0 * RAD);
      for (let i = 0; i < n; i += 1) {
        const cosLam = (clam[i] as number) * cl0 + (slam[i] as number) * sl0;
        const sinLam = (slam[i] as number) * cl0 - (clam[i] as number) * sl0;
        const cp = cphi[i] as number;
        const sp = sphi[i] as number;
        const z = s0 * sp + c0 * cp * cosLam;
        if (z <= 0.02) continue;
        const x = cp * sinLam;
        const y = c0 * sp - s0 * cp * cosLam;
        const u = clamp01((x * 0.85 - y * 0.35 + 1) / 2);
        const band = Math.min(BANDS - 1, Math.floor(u * BANDS));
        const level = Math.min(LEVELS - 1, Math.floor(Math.pow(z, 0.7) * LEVELS));
        const g = band * LEVELS + level;
        const k = groupN[g] as number;
        (groupX[g] as Float32Array)[k] = cx + R * x;
        (groupY[g] as Float32Array)[k] = cy - R * y;
        groupN[g] = k + 1;
      }
      for (let g = 0; g < BANDS * LEVELS; g += 1) {
        const count = groupN[g] as number;
        if (count === 0) continue;
        const level = g % LEVELS;
        const size = (1.1 + (0.9 * level) / (LEVELS - 1)) * dpr * Math.max(0.8, R / (260 * dpr));
        ctx.fillStyle = styles[g] as string;
        const gx = groupX[g] as Float32Array;
        const gy = groupY[g] as Float32Array;
        for (let i = 0; i < count; i += 1) {
          ctx.fillRect((gx[i] as number) - size / 2, (gy[i] as number) - size / 2, size, size);
        }
      }
    };

    const pill = (x: number, y: number, a: number, route: Route) => {
      const p = palette;
      const title = route.payee;
      const amount = formatMinor(route.minor, route.currency).replace(/\.00$/, "");
      const sub = `${OUTCOME_LABEL[route.outcome]} · ${route.fromPlace} to ${route.place}`;
      const f1 = 13 * dpr;
      const f2 = 11 * dpr;
      ctx.font = `500 ${f1}px ${p.sans}`;
      const wTitle = ctx.measureText(title).width;
      ctx.font = `400 ${f1}px ${p.mono}`;
      const wAmount = ctx.measureText(amount).width;
      ctx.font = `400 ${f2}px ${p.sans}`;
      const wSub = ctx.measureText(sub).width;
      const pad = 10 * dpr;
      const gap = 10 * dpr;
      const w = Math.max(wTitle + gap + wAmount, wSub) + pad * 2;
      const h = f1 + f2 + pad * 1.9;
      let bx = x + 14 * dpr;
      let by = y - h - 10 * dpr;
      if (bx + w > W - 4 * dpr) bx = x - w - 14 * dpr;
      if (by < 4 * dpr) by = y + 12 * dpr;
      bx = Math.max(4 * dpr, bx);

      ctx.globalAlpha = a;
      ctx.beginPath();
      ctx.roundRect(bx, by, w, h, 10 * dpr);
      ctx.fillStyle = rgba(p.surface, 0.92);
      ctx.fill();
      ctx.lineWidth = 1 * dpr;
      ctx.strokeStyle = rgba(colourFor(route.outcome, p), 0.55);
      ctx.stroke();

      ctx.textBaseline = "top";
      ctx.fillStyle = rgba(p.text, 1);
      ctx.font = `500 ${f1}px ${p.sans}`;
      ctx.fillText(title, bx + pad, by + pad * 0.8);
      ctx.font = `400 ${f1}px ${p.mono}`;
      ctx.fillStyle = rgba(route.outcome === "blocked" ? p.muted : colourFor("sealed", p), 1);
      ctx.fillText(amount, bx + w - pad - wAmount, by + pad * 0.8);
      ctx.font = `400 ${f2}px ${p.sans}`;
      ctx.fillStyle = rgba(route.outcome === "blocked" ? p.blocked : p.muted, 1);
      ctx.fillText(sub, bx + pad, by + pad * 0.8 + f1 + 5 * dpr);
      ctx.globalAlpha = 1;
    };

    const drawArc = (arc: Arc, now: number) => {
      const age = now - arc.born;
      const blocked = arc.route.outcome === "blocked";
      const end = blocked ? BLOCK_AT : 1;
      const head = end * easeInOut(clamp01(age / TRAVEL));
      const fading = clamp01((age - TRAVEL - HOLD) / FADE);
      const tail = easeInOut(fading) * head;
      const colour = colourFor(arc.route.outcome, palette);
      const last = arc.points.length - 1;

      ctx.lineWidth = 1.8 * dpr;
      ctx.lineCap = "round";
      ctx.strokeStyle = rgba(colour, 0.95 * (1 - fading * 0.6));
      ctx.shadowColor = rgba(colour, 0.8);
      ctx.shadowBlur = 10 * dpr;
      ctx.beginPath();
      let pen = false;
      let headAt: { x: number; y: number } | null = null;
      const steps = Math.max(2, Math.ceil(last * 1.5));
      for (let i = 0; i <= steps; i += 1) {
        const s = tail + ((head - tail) * i) / steps;
        const at = s * last;
        const i0 = Math.min(last - 1, Math.floor(at));
        const f = at - i0;
        const a = arc.points[i0] as LonLat;
        const b = arc.points[i0 + 1] as LonLat;
        const pt = project(
          {
            lon: a.lon + (((b.lon - a.lon + 540) % 360) - 180) * f,
            lat: a.lat + (b.lat - a.lat) * f,
          },
          Math.sin(Math.PI * s) * arc.lift,
        );
        if (!pt.front) {
          pen = false;
          continue;
        }
        if (pen) ctx.lineTo(pt.x, pt.y);
        else ctx.moveTo(pt.x, pt.y);
        pen = true;
        headAt = pt;
      }
      ctx.stroke();
      ctx.shadowBlur = 0;

      const arrived = age >= TRAVEL;
      if (!arrived && headAt !== null) {
        ctx.beginPath();
        ctx.arc(headAt.x, headAt.y, 3 * dpr, 0, Math.PI * 2);
        ctx.fillStyle = rgba(colour, 1);
        ctx.fill();
      }
      if (!arrived) return;

      const since = age - TRAVEL;
      const show = 1 - fading;
      let dest = headAt;
      if (!blocked) {
        const end = project(arc.route.to, 0);
        dest = end.front ? end : null;
      }
      if (dest === null) return;

      if (blocked) {
        // A cross where the payment stopped.
        const r = 5 * dpr;
        ctx.strokeStyle = rgba(palette.blocked, show);
        ctx.lineWidth = 2 * dpr;
        ctx.beginPath();
        ctx.moveTo(dest.x - r, dest.y - r);
        ctx.lineTo(dest.x + r, dest.y + r);
        ctx.moveTo(dest.x + r, dest.y - r);
        ctx.lineTo(dest.x - r, dest.y + r);
        ctx.stroke();
      } else {
        const pulse = clamp01(since / 1000);
        ctx.beginPath();
        ctx.arc(dest.x, dest.y, (4 + 20 * easeInOut(pulse)) * dpr, 0, Math.PI * 2);
        ctx.strokeStyle = rgba(colour, (1 - pulse) * show);
        ctx.lineWidth = 1.5 * dpr;
        ctx.stroke();
        ctx.beginPath();
        ctx.arc(dest.x, dest.y, 3.2 * dpr, 0, Math.PI * 2);
        ctx.fillStyle = rgba(colour, show);
        ctx.fill();
      }
      pill(dest.x, dest.y, clamp01(since / 260) * show, arc.route);
    };

    /** A small ring where each live payment set off, named once. */
    const drawOrigins = (now: number) => {
      const seen = new Set<string>();
      for (const a of arcs) {
        if (seen.has(a.route.fromPlace)) continue;
        seen.add(a.route.fromPlace);
        const pt = project(a.route.from, 0);
        if (!pt.front) continue;
        const beat = ((now - a.born) % 2000) / 2000;
        ctx.beginPath();
        ctx.arc(pt.x, pt.y, (4 + 12 * beat) * dpr, 0, Math.PI * 2);
        ctx.strokeStyle = rgba(palette.text, 0.5 * (1 - beat));
        ctx.lineWidth = 1 * dpr;
        ctx.stroke();
        ctx.beginPath();
        ctx.arc(pt.x, pt.y, 3 * dpr, 0, Math.PI * 2);
        ctx.fillStyle = rgba(palette.text, 0.95);
        ctx.fill();
        ctx.font = `500 ${12 * dpr}px ${palette.sans}`;
        ctx.textBaseline = "middle";
        ctx.textAlign = "right";
        ctx.fillStyle = rgba(palette.text, 0.85);
        ctx.fillText(a.route.fromPlace, pt.x - 8 * dpr, pt.y + 1 * dpr);
        ctx.textAlign = "left";
      }
    };

    const frame = (now: number) => {
      ctx.clearRect(0, 0, W, H);
      drawGlobe();
      arcs = arcs.filter((a) => now - a.born < LIFE);
      for (const a of arcs) drawArc(a, now);
      drawOrigins(now);
    };

    // Reduced motion: one still frame, with a few payments already landed.
    const drawStill = () => {
      lon0 = CENTRE_LON - 6;
      const at = 10_000;
      arcs = ROUTES.slice(0, 4).map((r) => makeArc(r, at - TRAVEL - 1200));
      frame(at);
    };

    let raf = 0;
    let running = false;
    let inView = true;
    let last = 0;
    const tick = (t: number) => {
      const dt = last === 0 ? 16 : Math.min(64, t - last);
      last = t;
      clock += dt;
      if (!dragging) drag *= Math.pow(0.965, dt / 16);
      lon0 = CENTRE_LON + SWAY_DEG * Math.sin((2 * Math.PI * clock) / SWAY_MS) + drag;
      if (clock - lastSpawn >= EVERY && arcs.length < MAX_ARCS) {
        spawn(clock);
        lastSpawn = clock;
      }
      frame(clock);
      raf = requestAnimationFrame(tick);
    };
    const start = () => {
      if (running || still || !inView || document.hidden) return;
      running = true;
      last = 0;
      raf = requestAnimationFrame(tick);
    };
    const stop = () => {
      running = false;
      cancelAnimationFrame(raf);
    };

    const redraw = () => {
      if (still) drawStill();
      else if (!running) frame(clock);
    };

    const ro = new ResizeObserver(() => {
      resize();
      redraw();
    });
    ro.observe(canvas);
    const io = new IntersectionObserver(([e]) => {
      inView = e?.isIntersecting ?? true;
      if (inView) start();
      else stop();
    });
    io.observe(canvas);
    const onVisibility = () => (document.hidden ? stop() : start());
    document.addEventListener("visibilitychange", onVisibility);
    const mo = new MutationObserver(() => {
      palette = readPalette(canvas);
      buildStyles();
      redraw();
    });
    mo.observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme"] });

    const onDown = (e: PointerEvent) => {
      if (still) return;
      dragging = true;
      dragStartX = e.clientX;
      dragStartOffset = drag;
      canvas.setPointerCapture(e.pointerId);
      canvas.dataset["dragging"] = "true";
    };
    const onMove = (e: PointerEvent) => {
      if (!dragging) return;
      const R = view().R / dpr;
      drag = dragStartOffset - ((e.clientX - dragStartX) / R) * 57;
    };
    const onUp = (e: PointerEvent) => {
      dragging = false;
      delete canvas.dataset["dragging"];
      if (canvas.hasPointerCapture(e.pointerId)) canvas.releasePointerCapture(e.pointerId);
    };
    canvas.addEventListener("pointerdown", onDown);
    canvas.addEventListener("pointermove", onMove);
    canvas.addEventListener("pointerup", onUp);
    canvas.addEventListener("pointercancel", onUp);

    if (still) drawStill();
    else start();

    return () => {
      stop();
      ro.disconnect();
      io.disconnect();
      mo.disconnect();
      document.removeEventListener("visibilitychange", onVisibility);
      canvas.removeEventListener("pointerdown", onDown);
      canvas.removeEventListener("pointermove", onMove);
      canvas.removeEventListener("pointerup", onUp);
      canvas.removeEventListener("pointercancel", onUp);
    };
  }, []);

  return (
    <figure className="dot-globe">
      <canvas
        ref={ref}
        className="dot-globe-canvas"
        role="img"
        aria-label="A globe of dots over Nigeria. Example sandbox payments move between Lagos, Abuja, Port Harcourt, Kano and cloud providers abroad: most paid by the mandate, some approved by a person, some blocked."
      />
      <figcaption className="dot-globe-key">
        <span>
          <StatusGlyph outcome="sealed" />
          Paid inside the mandate
        </span>
        <span>
          <StatusGlyph outcome="waited" />
          Waited for you
        </span>
        <span>
          <StatusGlyph outcome="blocked" />
          Blocked
        </span>
        <span className="dot-globe-note caption">
          Illustrative sandbox payments. Mock money only.
        </span>
      </figcaption>
    </figure>
  );
}
