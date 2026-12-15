"use client";

import {
  useEffect,
  useRef,
  useState,
  type CSSProperties,
  type PointerEvent,
  type ReactNode,
} from "react";
import { DEMO_RATE, RECEIPTS, type DemoReceipt, type Rail } from "../_lib/demo";
import { formatMinor, formatRate, nairaFor } from "../_lib/money";
import { ArrowIcon, BillIcon, CardIcon, CloseIcon, TransferIcon } from "./Icons";
import { Seal } from "./Seal";

const RAIL_ICON: Record<Rail, (p: { className?: string }) => ReactNode> = {
  card: CardIcon,
  transfer: TransferIcon,
  bill: BillIcon,
};

const RAIL_NAME: Record<Rail, string> = {
  card: "Dollar card",
  transfer: "Bank transfer",
  bill: "Bill payment",
};

function Amount({ r }: { r: DemoReceipt }) {
  return (
    <p className="receipt-amount">
      <span className="mono receipt-primary">{formatMinor(r.minor, r.currency)}</span>
      {r.currency === "USD" && (
        <span className="mono receipt-secondary">
          {formatMinor(nairaFor(r.minor, DEMO_RATE), "NGN")} at {formatRate(DEMO_RATE)}
        </span>
      )}
    </p>
  );
}

/** Degrees per second the ring turns on its own. */
const SPIN = 3.2;
const STEP = 360 / RECEIPTS.length;

/** The smallest turn from one angle to another, so the ring never spins the long way round. */
const nearest = (from: number, to: number) => from + ((((to - from) % 360) + 540) % 360) - 180;

/**
 * Receipts on a slowly turning ring, like a fan of cards. Hover, focus or
 * touch stops it; drag turns it; the arrows step one receipt at a time.
 * Open one to see the whole story: agent, task, rule, decision, money, seal.
 */
export function Receipts() {
  const viewRef = useRef<HTMLDivElement>(null);
  const ringRef = useRef<HTMLDivElement>(null);
  const dialogRef = useRef<HTMLDialogElement>(null);
  const angle = useRef(0);
  const target = useRef<number | null>(null);
  const hold = useRef(false);
  const drag = useRef({ down: false, moved: false, x: 0, start: 0, id: 0 });
  const [open, setOpen] = useState<DemoReceipt | null>(null);

  useEffect(() => {
    const view = viewRef.current;
    const ring = ringRef.current;
    if (view === null || ring === null) return;
    const still = matchMedia("(prefers-reduced-motion: reduce)").matches;
    let inView = false;
    let raf = 0;
    let last = 0;
    const paint = () => ring.style.setProperty("--turn", `${angle.current.toFixed(2)}deg`);
    const tick = (t: number) => {
      const dt = last === 0 ? 16 : Math.min(64, t - last);
      last = t;
      if (target.current !== null) {
        const gap = target.current - angle.current;
        angle.current += gap * Math.min(1, dt / 140);
        if (Math.abs(gap) < 0.05) {
          angle.current = target.current;
          target.current = null;
        }
      } else if (!hold.current && !drag.current.down && !still && inView) {
        angle.current -= (SPIN * dt) / 1000;
      }
      paint();
      raf = requestAnimationFrame(tick);
    };
    const io = new IntersectionObserver(([e]) => {
      inView = e?.isIntersecting ?? false;
    });
    io.observe(view);
    paint();
    raf = requestAnimationFrame(tick);
    return () => {
      cancelAnimationFrame(raf);
      io.disconnect();
    };
  }, []);

  function step(by: number) {
    const base = target.current ?? angle.current;
    target.current = Math.round((base + by * STEP) / STEP) * STEP;
  }

  function onPointerDown(e: PointerEvent<HTMLDivElement>) {
    if (e.button !== 0) return;
    drag.current = {
      down: true,
      moved: false,
      x: e.clientX,
      start: angle.current,
      id: e.pointerId,
    };
    target.current = null;
  }

  function onPointerMove(e: PointerEvent<HTMLDivElement>) {
    const d = drag.current;
    const view = viewRef.current;
    if (!d.down || view === null) return;
    const dx = e.clientX - d.x;
    if (!d.moved) {
      if (Math.abs(dx) < 6) return;
      d.moved = true;
      view.setPointerCapture(d.id);
      view.dataset["dragging"] = "true";
    }
    angle.current = d.start + dx * 0.06;
  }

  function onPointerUp() {
    const d = drag.current;
    const view = viewRef.current;
    if (!d.down) return;
    d.down = false;
    if (view !== null) {
      delete view.dataset["dragging"];
      if (view.hasPointerCapture(d.id)) view.releasePointerCapture(d.id);
    }
    if (d.moved) target.current = Math.round(angle.current / STEP) * STEP;
  }

  function show(r: DemoReceipt) {
    if (drag.current.moved) return;
    setOpen(r);
    dialogRef.current?.showModal();
  }

  return (
    <>
      <div
        className="ring-view"
        ref={viewRef}
        role="region"
        aria-label="Sealed receipts"
        onPointerEnter={() => (hold.current = true)}
        onPointerLeave={() => (hold.current = false)}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerCancel={onPointerUp}
      >
        <div className="ring" ref={ringRef}>
          {RECEIPTS.map((r, i) => {
            const Icon = RAIL_ICON[r.rail];
            return (
              <div
                className="ring-slot"
                key={r.id}
                style={{ "--at": `${i * STEP}deg` } as CSSProperties}
              >
                <button
                  type="button"
                  className="paper receipt"
                  data-outcome={r.outcome}
                  onClick={() => show(r)}
                  onFocus={() => {
                    hold.current = true;
                    target.current = nearest(angle.current, -i * STEP);
                  }}
                  onBlur={() => (hold.current = false)}
                  aria-label={`${r.payee}, ${formatMinor(r.minor, r.currency)}, ${r.outcome}. Open receipt`}
                >
                  <span className="receipt-head">
                    <span className="receipt-meta">
                      <Icon className="receipt-rail" />
                      <span className="mono">{r.time}</span>
                      <span className="receipt-place">{r.place}</span>
                    </span>
                    <Seal closed={r.outcome === "sealed"} className="receipt-seal" />
                  </span>
                  <span className="receipt-payee">{r.payee}</span>
                  <Amount r={r} />
                  <span className="receipt-task">{r.task}</span>
                  <span className="receipt-foot">
                    <span>{r.outcome === "sealed" ? `Sealed · ${r.agent}` : "Blocked"}</span>
                    <ArrowIcon className="receipt-open" />
                  </span>
                </button>
              </div>
            );
          })}
        </div>
      </div>
      <div className="ring-controls">
        <button
          type="button"
          className="icon-button"
          aria-label="Previous receipt"
          onClick={() => step(1)}
        >
          <ArrowIcon className="flip" />
        </button>
        <span className="ring-hint">Drag the ring, or open any receipt</span>
        <button
          type="button"
          className="icon-button"
          aria-label="Next receipt"
          onClick={() => step(-1)}
        >
          <ArrowIcon />
        </button>
      </div>

      <dialog
        ref={dialogRef}
        className="drawer"
        aria-label={open === null ? "Receipt" : `Receipt: ${open.payee}`}
        onClose={() => setOpen(null)}
        onClick={(e) => {
          // A click on the backdrop lands on the dialog itself.
          if (e.target === e.currentTarget) dialogRef.current?.close();
        }}
      >
        {open !== null && (
          <div className="drawer-body">
            <div className="drawer-head">
              <Seal closed={open.outcome === "sealed"} className="drawer-seal" />
              <button
                type="button"
                className="icon-button"
                aria-label="Close receipt"
                onClick={() => dialogRef.current?.close()}
              >
                <CloseIcon />
              </button>
            </div>
            <h3>{open.payee}</h3>
            <Amount r={open} />
            <ol className="story">
              <li>
                <span className="story-key">Agent</span>
                <span>{open.agent}</span>
              </li>
              <li>
                <span className="story-key">Task</span>
                <span>{open.task}</span>
              </li>
              <li>
                <span className="story-key">Mandate rule</span>
                <span>{open.rule}</span>
              </li>
              <li>
                <span className="story-key">Decision</span>
                <span className={open.outcome === "blocked" ? "story-blocked" : ""}>
                  {open.decision}
                </span>
              </li>
              <li>
                <span className="story-key">{RAIL_NAME[open.rail]}</span>
                <span>{open.route}</span>
              </li>
              {open.currency === "USD" && open.outcome === "sealed" && (
                <li>
                  <span className="story-key">Exchange</span>
                  <span className="mono story-fx">
                    <span>{formatMinor(open.minor, "USD")} charged</span>
                    <span>{formatRate(DEMO_RATE)}, locked on approval</span>
                    <span>
                      {formatMinor(nairaFor(open.minor, DEMO_RATE), "NGN")} from your wallet
                    </span>
                  </span>
                </li>
              )}
              <li>
                <span className="story-key">Seal</span>
                <span className="mono">{open.seal}</span>
              </li>
            </ol>
          </div>
        )}
      </dialog>
    </>
  );
}
