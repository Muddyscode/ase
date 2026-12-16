"use client";

import { useEffect, useRef, useState, type KeyboardEvent } from "react";
import { formatMinor } from "../_lib/money";
import { OUTCOME_LABEL, SCENARIOS } from "../_lib/stories";
import { StatusGlyph } from "./StatusGlyph";

const STEP_MS = 1600;
const HOLD_MS = 3200;

const amountOf = (minor: bigint, currency: "USD" | "NGN") =>
  formatMinor(minor, currency).replace(/\.00$/, "");

/**
 * Four Nigerian businesses, one night each. Payments land one by one, the
 * scene holds, then the next business plays. It loops, pauses when it is off
 * screen or the tab is hidden, and the arrow keys move through the list. With
 * reduced motion every payment is shown at once and nothing advances.
 */
export function ScenarioPlayer() {
  const [active, setActive] = useState(0);
  const [shown, setShown] = useState(0);
  const [still, setStill] = useState(false);
  const [inView, setInView] = useState(false);
  const [paused, setPaused] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const tabs = useRef<(HTMLButtonElement | null)[]>([]);
  const scene = SCENARIOS[active] ?? SCENARIOS[0]!;

  useEffect(() => {
    setStill(matchMedia("(prefers-reduced-motion: reduce)").matches);
    const el = root.current;
    if (!el) return;
    const io = new IntersectionObserver(([e]) => setInView(e?.isIntersecting ?? false), {
      threshold: 0.25,
    });
    io.observe(el);
    return () => io.disconnect();
  }, []);

  useEffect(() => {
    if (still || !inView || paused) return;
    const total = scene.payments.length;
    const wait = shown < total ? (shown === 0 ? 500 : STEP_MS) : HOLD_MS;
    const id = window.setTimeout(() => {
      if (document.hidden) return;
      if (shown < total) setShown(shown + 1);
      else {
        setActive((active + 1) % SCENARIOS.length);
        setShown(0);
      }
    }, wait);
    return () => window.clearTimeout(id);
  }, [still, inView, paused, shown, active, scene.payments.length]);

  function choose(i: number) {
    setActive(i);
    setShown(still ? SCENARIOS[i]!.payments.length : 0);
  }

  function onKeyDown(e: KeyboardEvent) {
    const step =
      e.key === "ArrowRight" || e.key === "ArrowDown"
        ? 1
        : e.key === "ArrowLeft" || e.key === "ArrowUp"
          ? -1
          : 0;
    if (step === 0) return;
    e.preventDefault();
    const next = (active + step + SCENARIOS.length) % SCENARIOS.length;
    choose(next);
    tabs.current[next]?.focus();
  }

  const visible = still ? scene.payments.length : shown;

  return (
    <div className="player rise" ref={root}>
      <div
        className="player-list"
        role="tablist"
        aria-label="Businesses"
        aria-orientation="vertical"
        onKeyDown={onKeyDown}
      >
        {SCENARIOS.map((s, i) => (
          <button
            key={s.id}
            ref={(el) => {
              tabs.current[i] = el;
            }}
            type="button"
            role="tab"
            id={`scene-tab-${s.id}`}
            aria-controls={`scene-${s.id}`}
            aria-selected={i === active}
            tabIndex={i === active ? 0 : -1}
            className="player-tab"
            onClick={() => choose(i)}
          >
            <span className="player-tab-who">{s.who}</span>
            <span className="player-tab-where">{s.where}</span>
            {i === active && !still && (
              <span
                className="player-tab-bar"
                aria-hidden="true"
                style={{ transform: `scaleX(${visible / s.payments.length})` }}
              />
            )}
          </button>
        ))}
        <button
          type="button"
          className="link-button player-pause"
          onClick={() => setPaused(!paused)}
          hidden={still}
        >
          {paused ? "Play" : "Pause"}
        </button>
      </div>

      <div
        className="player-stage"
        role="tabpanel"
        id={`scene-${scene.id}`}
        aria-labelledby={`scene-tab-${scene.id}`}
      >
        <div className="player-head">
          <p className="player-agent">{scene.agent}</p>
          <p className="player-line">{scene.line}</p>
          <p className="mono player-budget">Mandate: {amountOf(scene.budgetKobo, "NGN")} a month</p>
        </div>
        <ol className="player-feed" aria-live="polite">
          {scene.payments.slice(0, visible).map((p) => (
            <li
              key={`${scene.id}-${p.at}-${p.payee}`}
              className={`feed-row feed-row--${p.outcome}`}
            >
              <span className="mono feed-at">{p.at}</span>
              <span className="feed-payee">{p.payee}</span>
              <span className="mono feed-amount">{amountOf(p.minor, p.currency)}</span>
              <span className="feed-note">{p.note}</span>
              <span className="feed-status">
                <StatusGlyph outcome={p.outcome} />
                {OUTCOME_LABEL[p.outcome]}
              </span>
            </li>
          ))}
        </ol>
        <p className="player-summary">{visible >= scene.payments.length ? scene.summary : " "}</p>
      </div>
    </div>
  );
}
