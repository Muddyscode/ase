"use client";

import { useEffect, useRef, type PointerEvent } from "react";
import { decayVelocity } from "../_lib/motion";
import { Seal } from "./Seal";

interface Receipt {
  time: string;
  merchant: string;
  amount: string;
  naira: string | null;
  reason: string;
  outcome: "sealed" | "blocked";
  note: string;
}

const RECEIPTS: readonly Receipt[] = [
  {
    time: "03:02",
    merchant: "vercel.com",
    amount: "$20.00",
    naira: "₦30,760.00",
    reason: "Keep the production deploy running.",
    outcome: "sealed",
    note: "Approved by the mandate.",
  },
  {
    time: "03:17",
    merchant: "openai.com",
    amount: "$50.00",
    naira: "₦76,900.00",
    reason: "Renew the API key before the nightly batch.",
    outcome: "sealed",
    note: "First issuer timed out. Paid through the second.",
  },
  {
    time: "03:41",
    merchant: "casino.example",
    amount: "$15.00",
    naira: null,
    reason: "Top up account.",
    outcome: "blocked",
    note: "Merchant not allowed by the mandate.",
  },
  {
    time: "04:05",
    merchant: "huggingface.co",
    amount: "$9.00",
    naira: "₦13,842.00",
    reason: "Pay for the dataset the agents are training on.",
    outcome: "sealed",
    note: "Approved by the mandate.",
  },
  {
    time: "07:30",
    merchant: "aws.amazon.com",
    amount: "$140.00",
    naira: "₦215,320.00",
    reason: "Scale the database for launch week.",
    outcome: "sealed",
    note: "Above $100. Approved by you over breakfast.",
  },
];

/**
 * Receipts at 3am, in a row you can drag. Touch uses the browser's own
 * scrolling; a mouse drag is added here, with a little momentum, then the
 * row snaps to the nearest receipt.
 */
export function ReceiptCarousel() {
  const trackRef = useRef<HTMLDivElement>(null);
  const drag = useRef({ active: false, startX: 0, startScroll: 0, lastX: 0, lastT: 0, v: 0 });
  const frame = useRef(0);

  useEffect(() => () => cancelAnimationFrame(frame.current), []);

  function onPointerDown(e: PointerEvent<HTMLDivElement>) {
    const track = trackRef.current;
    if (track === null || e.pointerType !== "mouse" || e.button !== 0) return;
    cancelAnimationFrame(frame.current);
    track.setPointerCapture(e.pointerId);
    track.dataset["dragging"] = "true";
    drag.current = {
      active: true,
      startX: e.clientX,
      startScroll: track.scrollLeft,
      lastX: e.clientX,
      lastT: e.timeStamp,
      v: 0,
    };
  }

  function onPointerMove(e: PointerEvent<HTMLDivElement>) {
    const track = trackRef.current;
    const d = drag.current;
    if (track === null || !d.active) return;
    track.scrollLeft = d.startScroll - (e.clientX - d.startX);
    const dt = e.timeStamp - d.lastT;
    if (dt > 0) d.v = (e.clientX - d.lastX) / dt;
    d.lastX = e.clientX;
    d.lastT = e.timeStamp;
  }

  function onPointerUp(e: PointerEvent<HTMLDivElement>) {
    const track = trackRef.current;
    const d = drag.current;
    if (track === null || !d.active) return;
    d.active = false;
    track.releasePointerCapture(e.pointerId);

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

  return (
    <div
      className="track"
      ref={trackRef}
      tabIndex={0}
      role="region"
      aria-label="Sealed receipts"
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUp}
      onPointerCancel={onPointerUp}
    >
      {RECEIPTS.map((r) => (
        <article className="paper receipt" key={`${r.time}-${r.merchant}`} data-outcome={r.outcome}>
          <div className="receipt-head">
            <span className="mono">{r.time}</span>
            <Seal closed={r.outcome === "sealed"} className="receipt-seal" />
          </div>
          <h3>{r.merchant}</h3>
          <p className="receipt-amount mono">
            {r.amount}
            {r.naira !== null && <span className="receipt-naira">{r.naira}</span>}
          </p>
          <p className="receipt-reason">&ldquo;{r.reason}&rdquo;</p>
          <p className="receipt-note">{r.note}</p>
        </article>
      ))}
    </div>
  );
}
