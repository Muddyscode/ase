"use client";

import { useEffect, useRef, useState, useTransition } from "react";
import { CloseIcon, PauseIcon, PlayIcon } from "../../_components/Icons";
import { pauseAgent, resumeAgent } from "./actions";
import { pauseDetail, pauseWords, type Pause } from "./format";

const CHOICES = [
  { value: "1h", label: "For 1 hour", hint: "Then it works again on its own." },
  { value: "until_morning", label: "Until 08:00 tomorrow", hint: "Lagos time." },
  {
    value: "until_resumed",
    label: "Until an owner resumes it",
    hint: "Nothing restarts it but you.",
  },
] as const;

/** The window event the search palette sends to open this dialog. */
export const OPEN_PAUSE = "ase:open-pause";

/**
 * Screen 61. The state chip sits in the bar on every /app page; owners can
 * open the dialog from it (or from search). Everyone else sees the state
 * only, because only owners can pause (ADR 0016, rule 20).
 */
export function PauseControl({
  initial,
  canPause,
  nowMs,
}: {
  initial: Pause;
  canPause: boolean;
  nowMs: number;
}) {
  const [pause, setPause] = useState(initial);
  const [choice, setChoice] = useState<(typeof CHOICES)[number]["value"]>("1h");
  const [problem, setProblem] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const dialog = useRef<HTMLDialogElement>(null);

  useEffect(() => setPause(initial), [initial]);

  useEffect(() => {
    if (!canPause) return;
    const open = () => dialog.current?.showModal();
    window.addEventListener(OPEN_PAUSE, open);
    return () => window.removeEventListener(OPEN_PAUSE, open);
  }, [canPause]);

  function submit() {
    setProblem(null);
    start(async () => {
      const r = pause.paused ? await resumeAgent() : await pauseAgent(choice);
      if (!r.ok) {
        setProblem(r.message);
        return;
      }
      setPause(r.value);
      dialog.current?.close();
    });
  }

  const words = pauseWords(pause, nowMs);
  const chip = (
    <>
      <span className={`sh-pulse${pause.paused ? " is-paused" : ""}`} aria-hidden="true" />
      <span>{words}</span>
    </>
  );

  if (!canPause) {
    return (
      <span className="sh-chip" role="status">
        {chip}
      </span>
    );
  }

  return (
    <>
      <button
        type="button"
        className="sh-chip sh-chip--button"
        aria-haspopup="dialog"
        onClick={() => {
          setProblem(null);
          dialog.current?.showModal();
        }}
      >
        {chip}
      </button>
      <dialog
        ref={dialog}
        className="sh-dialog"
        aria-labelledby="pause-title"
        onClick={(e) => {
          // A click on the backdrop lands on the dialog itself.
          if (e.target === dialog.current) dialog.current.close();
        }}
      >
        <div className="sh-dialog-body">
          <header className="sh-dialog-head">
            <span className="sh-dialog-icon" aria-hidden="true">
              {pause.paused ? <PlayIcon /> : <PauseIcon />}
            </span>
            <h2 id="pause-title">{pause.paused ? "Resume the agent?" : "Pause the agent"}</h2>
            <button
              type="button"
              className="sh-icon-button"
              aria-label="Close"
              onClick={() => dialog.current?.close()}
            >
              <CloseIcon />
            </button>
          </header>
          <p className="sh-dialog-lede">{pauseDetail(pause, nowMs)}</p>
          {!pause.paused && (
            <fieldset className="sh-choices">
              <legend className="sh-hidden">How long</legend>
              {CHOICES.map((c) => (
                <label key={c.value} className="sh-choice">
                  <input
                    type="radio"
                    name="pause-for"
                    value={c.value}
                    checked={choice === c.value}
                    onChange={() => setChoice(c.value)}
                  />
                  <span className="sh-choice-mark" aria-hidden="true" />
                  <span className="sh-choice-words">
                    <span>{c.label}</span>
                    <span className="muted">{c.hint}</span>
                  </span>
                </label>
              ))}
            </fieldset>
          )}
          {problem !== null && (
            <p className="sh-problem" role="alert">
              {problem}
            </p>
          )}
          <div className="sh-dialog-actions">
            <button
              type="button"
              className="button button--secondary"
              onClick={() => dialog.current?.close()}
            >
              <span className="button-label">
                <span>Keep as is</span>
                <span aria-hidden="true">Keep as is</span>
              </span>
            </button>
            <button
              type="button"
              className="button button--primary"
              onClick={submit}
              disabled={pending}
              aria-busy={pending}
            >
              <span className="button-label">
                <span>{pause.paused ? "Resume now" : "Pause the agent"}</span>
                <span aria-hidden="true">{pause.paused ? "Resume now" : "Pause the agent"}</span>
              </span>
            </button>
          </div>
        </div>
      </dialog>
    </>
  );
}
