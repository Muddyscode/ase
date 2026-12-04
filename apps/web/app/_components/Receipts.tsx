"use client";

import { useEffect, useRef, useState, type PointerEvent, type ReactNode } from "react";
import { DEMO_RATE, RECEIPTS, type DemoReceipt, type Rail } from "../_lib/demo";
import { formatMinor, formatRate, nairaFor } from "../_lib/money";
import { decayVelocity } from "../_lib/motion";
import { ArrowIcon, BillIcon, CardIcon, CloseIcon, TransferIcon } from "./Icons";
import { Seal } from "./Seal";

/** Movement in px before a press counts as a drag rather than a click. */
const DRAG_THRESHOLD = 5;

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

/**
 * Receipts in a row you can drag (mouse) or swipe (touch). Open one to see
 * the whole story: agent, task, rule, decision, money and seal.
 */
export function Receipts() {
  const trackRef = useRef<HTMLDivElement>(null);
  const dialogRef = useRef<HTMLDialogElement>(null);
  const drag = useRef({
    down: false,
    moved: false,
    id: 0,
    startX: 0,
    startScroll: 0,
    lastX: 0,
    lastT: 0,
    v: 0,
  });
  const frame = useRef(0);
  const [open, setOpen] = useState<DemoReceipt | null>(null);

  useEffect(() => () => cancelAnimationFrame(frame.current), []);

  function onPointerDown(e: PointerEvent<HTMLDivElement>) {
    drag.current.moved = false;
    if (trackRef.current === null || e.pointerType !== "mouse" || e.button !== 0) return;
    cancelAnimationFrame(frame.current);
    drag.current = {
      down: true,
      moved: false,
      id: e.pointerId,
      startX: e.clientX,
      startScroll: trackRef.current.scrollLeft,
      lastX: e.clientX,
      lastT: e.timeStamp,
      v: 0,
    };
  }

  function onPointerMove(e: PointerEvent<HTMLDivElement>) {
    const track = trackRef.current;
    const d = drag.current;
    if (track === null || !d.down) return;
    const dx = e.clientX - d.startX;
    if (!d.moved) {
      if (Math.abs(dx) < DRAG_THRESHOLD) return;
      // Capture only once it is a real drag, so a plain click still reaches the receipt.
      d.moved = true;
      track.setPointerCapture(d.id);
      track.dataset["dragging"] = "true";
    }
    track.scrollLeft = d.startScroll - dx;
    const dt = e.timeStamp - d.lastT;
    if (dt > 0) d.v = (e.clientX - d.lastX) / dt;
    d.lastX = e.clientX;
    d.lastT = e.timeStamp;
  }

  function onPointerUp() {
    const track = trackRef.current;
    const d = drag.current;
    if (track === null || !d.down) return;
    d.down = false;
    if (!d.moved) return;
    if (track.hasPointerCapture(d.id)) track.releasePointerCapture(d.id);

    let v = d.v;
    let last = performance.now();
    const glide = (now: number) => {
      const dt = now - last;
      last = now;
      track.scrollLeft -= v * dt;
      v = decayVelocity(v, dt);
      if (v !== 0) {
        frame.current = requestAnimationFrame(glide);
      } else {
        // Re-enabling snap lets the browser settle on the nearest receipt.
        delete track.dataset["dragging"];
      }
    };
    frame.current = requestAnimationFrame(glide);
  }

  function show(r: DemoReceipt) {
    if (drag.current.moved) return;
    setOpen(r);
    dialogRef.current?.showModal();
  }

  return (
    <>
      <div
        className="track"
        ref={trackRef}
        role="region"
        aria-label="Sealed receipts"
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerCancel={onPointerUp}
      >
        {RECEIPTS.map((r) => {
          const Icon = RAIL_ICON[r.rail];
          return (
            <button
              type="button"
              className="paper receipt"
              key={r.id}
              data-outcome={r.outcome}
              onClick={() => show(r)}
              aria-label={`${r.payee}, ${formatMinor(r.minor, r.currency)}, ${r.outcome}. Open receipt`}
            >
              <span className="receipt-head">
                <span className="receipt-meta">
                  <Icon className="receipt-rail" />
                  <span className="mono">{r.time}</span>
                </span>
                <Seal closed={r.outcome === "sealed"} className="receipt-seal" />
              </span>
              <span className="receipt-payee">{r.payee}</span>
              <Amount r={r} />
              <span className="receipt-task">{r.task}</span>
              <span className="receipt-foot">
                <span>{r.outcome === "sealed" ? "Sealed" : "Blocked"}</span>
                <ArrowIcon className="receipt-open" />
              </span>
            </button>
          );
        })}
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
