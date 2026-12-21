"use client";

import type { v1 } from "@ase/contracts";
import { useState, useTransition } from "react";
import { savePreferences } from "../_shell/actions";

type Prefs = v1.NotificationPreferences;

const ROWS: readonly { key: keyof Prefs; title: string; detail: string }[] = [
  {
    key: "approvalsWaiting",
    title: "Approvals waiting for me",
    detail: "As soon as a payment needs your answer.",
  },
  {
    key: "paymentProblems",
    title: "Blocked or failed payments",
    detail: "Right away, so nothing stalls quietly.",
  },
  {
    key: "dailySummary",
    title: "Daily summary",
    detail: "What the agent paid, at 18:00 Lagos time.",
  },
  {
    key: "repeatingPayments",
    title: "Repeating payments",
    detail: "A reminder the day before, and a receipt or a problem after.",
  },
  { key: "productNews", title: "Product news", detail: "New things in Àṣẹ. Rarely." },
];

/**
 * Rule 30: each person chooses which notices they get. A switch saves at
 * once and flips back if the API refuses, with the reason shown.
 */
export function Preferences({ initial }: { initial: Prefs }) {
  const [prefs, setPrefs] = useState(initial);
  const [problem, setProblem] = useState<string | null>(null);
  const [pending, start] = useTransition();

  function flip(key: keyof Prefs) {
    const before = prefs;
    const next = { ...prefs, [key]: !prefs[key] };
    setPrefs(next);
    setProblem(null);
    start(async () => {
      const r = await savePreferences(next);
      if (r.ok) setPrefs(r.value);
      else {
        setPrefs(before);
        setProblem(r.message);
      }
    });
  }

  return (
    <section className="nt-prefs" aria-labelledby="prefs-title" aria-busy={pending}>
      <h2 id="prefs-title" className="nt-section-title">
        What reaches you
      </h2>
      <p className="muted nt-prefs-lede">
        Only you see these. Each person on the team picks their own.
      </p>
      <ul className="nt-pref-list">
        {ROWS.map((row) => (
          <li key={row.key} className="nt-pref">
            <span className="nt-pref-words">
              <span id={`pref-${row.key}`}>{row.title}</span>
              <span className="muted">{row.detail}</span>
            </span>
            <button
              type="button"
              role="switch"
              aria-checked={prefs[row.key]}
              aria-labelledby={`pref-${row.key}`}
              className="sh-switch"
              onClick={() => flip(row.key)}
            >
              <span className="sh-switch-knob" aria-hidden="true" />
            </button>
          </li>
        ))}
      </ul>
      {problem !== null && (
        <p className="sh-problem" role="alert">
          {problem}
        </p>
      )}
    </section>
  );
}
