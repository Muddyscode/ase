"use client";

import { useEffect, useRef, useState } from "react";
import { Seal } from "./Seal";

/** The eight checks every payment passes, in the order the API runs them. */
const CHECKS = [
  "Agent key is active",
  "Mandate is active",
  "Under the ₦500,000 single-payment cap",
  "Inside the ₦2.5m monthly budget (₦314,600 used)",
  "PHED is a saved payee on the mandate",
  "Not a repeat within the hour",
  "Inside 6 am to midnight",
  "Below the line that asks you first",
];

/**
 * A payment arrives as a notification. As it scrolls into view it unfolds
 * into the full receipt and the seal's checks pass one by one, then the seal
 * closes. With reduced motion it arrives already unfolded and sealed.
 */
export function ReceiptNotification() {
  const ref = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    if (matchMedia("(prefers-reduced-motion: reduce)").matches) {
      setOpen(true);
      return;
    }
    const io = new IntersectionObserver(
      ([e]) => {
        if (e?.isIntersecting) {
          window.setTimeout(() => setOpen(true), 600);
          io.disconnect();
        }
      },
      { threshold: 0.5 },
    );
    io.observe(el);
    return () => io.disconnect();
  }, []);

  return (
    <div className="receipt-note" ref={ref} data-open={open ? "true" : "false"}>
      <div className="receipt-note-head">
        <Seal closed={open} className="receipt-note-seal" />
        <div>
          <p className="receipt-note-title">PHED prepaid, GRA branch</p>
          <p className="receipt-note-sub">Paid by Ops agent at 9:12 pm</p>
        </div>
        <span className="mono receipt-note-amount">₦50,000</span>
      </div>
      <div className="receipt-note-body" aria-hidden={open ? undefined : true}>
        <dl className="receipt-note-facts">
          <div>
            <dt>Why</dt>
            <dd>The meter was at 20 units and the kitchen runs all night.</dd>
          </div>
          <div>
            <dt>Rail</dt>
            <dd>Bill payment through Monnify, after the mandate check</dd>
          </div>
          <div>
            <dt>Token</dt>
            <dd className="mono">4821 0093 …</dd>
          </div>
        </dl>
        <ul className="receipt-note-checks">
          {CHECKS.map((c, i) => (
            <li key={c} style={{ ["--i" as string]: i }}>
              <svg
                viewBox="0 0 16 16"
                width="14"
                height="14"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.75"
                strokeLinecap="round"
                strokeLinejoin="round"
                aria-hidden="true"
              >
                <path d="M3.5 8.4l2.9 2.9 6-6.3" />
              </svg>
              {c}
            </li>
          ))}
        </ul>
        <p className="mono receipt-note-chain">Sealed and chained to receipt 0187 · sandbox</p>
      </div>
    </div>
  );
}
