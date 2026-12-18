"use client";

import Link from "next/link";
import { useEffect, useState, useTransition } from "react";
import { Wordmark } from "../_components/Wordmark";
import {
  EMPTY,
  STORAGE_KEY,
  answer,
  back,
  chooseAudience,
  isList,
  nairaToMinor,
  next,
  problems,
  restore,
  save,
  stepsFor,
  type FlowState,
  type Question,
} from "./_lib/flow";
import { finishOnboarding, type FinishResult } from "./actions";

/**
 * The working shell of screens 39 to 45: steps, saved answers and the last
 * send. Its look follows the Figma frames once they can be read again.
 */
export function WelcomeFlow() {
  const [state, setState] = useState<FlowState>(EMPTY);
  const [tried, setTried] = useState(false);
  const [result, setResult] = useState<FinishResult | null>(null);
  const [sending, startSending] = useTransition();

  // Pick up where the person left off. Read after the first paint, so the
  // server's markup and the browser's first render agree.
  useEffect(() => {
    setState(restore(window.localStorage.getItem(STORAGE_KEY)));
  }, []);
  useEffect(() => {
    if (state !== EMPTY) window.localStorage.setItem(STORAGE_KEY, save(state));
  }, [state]);

  const steps = state.audience === null ? null : stepsFor(state.audience);
  const step = steps?.[state.at];
  const last = steps !== null && state.at === steps.length - 1;
  const shown = step === undefined || !tried ? [] : problems(step, state.answers);

  function go() {
    if (step === undefined) return;
    if (problems(step, state.answers).length > 0) {
      setTried(true);
      return;
    }
    setTried(false);
    if (!last) {
      setState(next(state));
      return;
    }
    startSending(async () => {
      const r = await finishOnboarding(save(state));
      setResult(r);
      if (r.ok) window.localStorage.removeItem(STORAGE_KEY);
    });
  }

  if (result?.ok === true) {
    return (
      <main className="signin welcome">
        <section className="signin-panel">
          <div className="signin-body">
            <h1>Your workspace is ready</h1>
            {result.invited.length > 0 && (
              <>
                <p className="signin-lede">
                  Send each person their own link. It works once, and you won&apos;t see it again.
                </p>
                <ul className="welcome-links">
                  {result.invited.map((i) => (
                    <li key={i.email}>
                      <span>{i.email}</span>
                      <code>{i.link}</code>
                    </li>
                  ))}
                </ul>
              </>
            )}
            {result.notInvited.map((n) => (
              <p key={n.email} className="signin-error" role="alert">
                {n.email}: {n.message}
              </p>
            ))}
            <Link className="signin-submit" href="/app">
              Go to your home
            </Link>
          </div>
        </section>
      </main>
    );
  }

  return (
    <main className="signin welcome">
      <section className="signin-panel" aria-labelledby="welcome-title">
        <Link href="/" className="signin-home" aria-label="àṣẹ home">
          <Wordmark />
        </Link>
        <div className="signin-body">
          {steps !== null && (
            <p className="welcome-progress" aria-live="polite">
              Step {state.at + 1} of {steps.length}
            </p>
          )}
          <h1 id="welcome-title">{step?.title ?? "Who is Àṣẹ working for?"}</h1>

          {(step === undefined || step.id === "who") && (
            <fieldset className="welcome-choices">
              <legend className="visually-hidden">Who is Àṣẹ working for?</legend>
              {(
                [
                  ["founder", "A founder"],
                  ["business", "A business"],
                  ["household", "Me and my household"],
                ] as const
              ).map(([value, label]) => (
                <label key={value} className="welcome-choice">
                  <input
                    type="radio"
                    name="audience"
                    checked={state.audience === value}
                    onChange={() => setState(chooseAudience(state, value))}
                  />
                  {label}
                </label>
              ))}
              <p className="access-hint">
                Building on Àṣẹ? <Link href="/developers">Request API access</Link>
              </p>
            </fieldset>
          )}

          {step !== undefined &&
            step.id !== "who" &&
            step.questions.map((q) => (
              <Field
                key={q.key}
                q={q}
                state={state}
                error={shown.find((p) => p.key === q.key)?.message ?? null}
                onChange={(v) => setState(answer(state, q.key, v))}
              />
            ))}

          {result?.ok === false && (
            <p className="signin-error" role="alert">
              {result.message}
            </p>
          )}

          <div className="welcome-actions">
            {state.at > 0 && (
              <button type="button" className="link-button" onClick={() => setState(back(state))}>
                Back
              </button>
            )}
            <button
              type="button"
              className="signin-submit"
              disabled={state.audience === null || sending}
              onClick={go}
            >
              {last ? (sending ? "Setting up" : "Finish") : "Continue"}
            </button>
          </div>
        </div>
      </section>
    </main>
  );
}

function Field({
  q,
  state,
  error,
  onChange,
}: {
  q: Question;
  state: FlowState;
  error: string | null;
  onChange: (v: string | string[] | boolean) => void;
}) {
  const v = state.answers[q.key];
  const id = `q-${q.key}`;
  const err =
    error === null ? null : (
      <p id={`${id}-error`} className="signin-error" role="alert">
        {error}
      </p>
    );
  switch (q.kind) {
    case "text":
      return (
        <div className="signin-field">
          <input
            id={id}
            maxLength={q.max}
            placeholder=" "
            value={typeof v === "string" ? v : ""}
            aria-invalid={error !== null}
            onChange={(e) => onChange(e.target.value)}
          />
          <label htmlFor={id}>
            {q.label}
            {q.optional === true ? " (optional)" : ""}
          </label>
          {err}
        </div>
      );
    case "naira":
      return (
        <NairaField
          id={id}
          label={q.label}
          optional={q.optional === true}
          value={v}
          onChange={onChange}
          error={err}
        />
      );
    case "yesNo":
      return (
        <fieldset className="welcome-choices">
          <legend>{q.label}</legend>
          {([true, false] as const).map((b) => (
            <label key={String(b)} className="welcome-choice">
              <input type="radio" name={id} checked={v === b} onChange={() => onChange(b)} />
              {b ? "Yes" : "No"}
            </label>
          ))}
          {err}
        </fieldset>
      );
    case "one":
    case "many": {
      const picked = isList(v) ? v : [];
      return (
        <fieldset className="welcome-choices">
          <legend>{q.label}</legend>
          {q.choices.map((ch) => (
            <label key={ch.value} className="welcome-choice">
              <input
                type={q.kind === "one" ? "radio" : "checkbox"}
                name={id}
                checked={q.kind === "one" ? v === ch.value : picked.includes(ch.value)}
                onChange={() =>
                  onChange(
                    q.kind === "one"
                      ? ch.value
                      : picked.includes(ch.value)
                        ? picked.filter((p) => p !== ch.value)
                        : [...picked, ch.value],
                  )
                }
              />
              {ch.label}
            </label>
          ))}
          {err}
        </fieldset>
      );
    }
    case "list": {
      const items = isList(v) ? v : [];
      return (
        <div className="signin-field">
          <textarea
            id={id}
            rows={3}
            placeholder=" "
            value={items.join("\n")}
            aria-invalid={error !== null}
            aria-describedby={`${id}-hint`}
            onChange={(e) => onChange(e.target.value === "" ? [] : e.target.value.split("\n"))}
          />
          <label htmlFor={id}>{q.label}</label>
          <p id={`${id}-hint`} className="access-hint">
            One {q.item === "email" ? "email address" : "name"} a line.
          </p>
          {err}
        </div>
      );
    }
  }
}

/** Typed in whole naira, kept as kobo. Shows what was typed until it reads as an amount. */
function NairaField({
  id,
  label,
  optional,
  value,
  onChange,
  error,
}: {
  id: string;
  label: string;
  optional: boolean;
  value: unknown;
  onChange: (v: string) => void;
  error: React.ReactNode;
}) {
  const [typed, setTyped] = useState(() =>
    typeof value === "string" && value.length > 2
      ? Number(value.slice(0, -2)).toLocaleString("en-NG")
      : "",
  );
  return (
    <div className="signin-field">
      <input
        id={id}
        inputMode="numeric"
        placeholder=" "
        value={typed}
        aria-invalid={error !== null}
        onChange={(e) => {
          setTyped(e.target.value);
          onChange(e.target.value.trim() === "" ? "" : (nairaToMinor(e.target.value) ?? "bad"));
        }}
      />
      <label htmlFor={id}>
        {label} (₦){optional ? " (optional)" : ""}
      </label>
      {error}
    </div>
  );
}
