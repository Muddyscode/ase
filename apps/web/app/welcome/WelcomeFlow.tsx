"use client";

import Link from "next/link";
import { useEffect, useRef, useState, useTransition, type ReactNode } from "react";
import { CopyButton } from "../_components/CopyButton";
import { ArrowIcon } from "../_components/Icons";
import { Seal } from "../_components/Seal";
import { Wordmark } from "../_components/Wordmark";
import {
  AskIcon,
  BackIcon,
  BusinessIcon,
  FounderIcon,
  HouseholdIcon,
  LimitIcon,
  RemoveIcon,
  RoutineIcon,
  Tick,
} from "./_components/WelcomeIcons";
import { WelcomePreview } from "./_components/WelcomePreview";
import { AUDIENCES, POWER_LINES, STEP_LABEL, lede } from "./_lib/copy";
import {
  EMPTY,
  STEP_ORDER,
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
  type Audience,
  type FlowState,
  type Question,
} from "./_lib/flow";
import { finishOnboarding, type FinishResult } from "./actions";

const AUDIENCE_ICON: Record<Audience, () => ReactNode> = {
  founder: FounderIcon,
  business: BusinessIcon,
  household: HouseholdIcon,
};
const POWER_ICON: Record<string, () => ReactNode> = {
  ask_every_time: AskIcon,
  within_limits: LimitIcon,
  routine_bills: RoutineIcon,
};

/**
 * Screens 39 to 45. One step at a time on the left; on the right, the
 * workspace being set up, drawn from the answers as they are given. Built
 * from the spec and the design system while Figma can't be read; to be
 * checked against the frames once it can.
 */
/** What screen 19 says before the questions start. */
export interface Arrival {
  readonly workspace: string;
  /** The day the sandbox request was approved, already worded; null if there was no request. */
  readonly approvedOn: string | null;
}

/**
 * `suggested` is what they picked at sign-up, if they did; they can change it.
 * `arrival` feeds screen 19, the welcome shown before the first question.
 */
export function WelcomeFlow({
  suggested = null,
  arrival = null,
}: {
  suggested?: Audience | null;
  arrival?: Arrival | null;
}) {
  const [state, setState] = useState<FlowState>(EMPTY);
  // Screen 19 shows until they start. Someone coming back mid-way skips it.
  const [started, setStarted] = useState(arrival === null);
  const [ready, setReady] = useState(false);
  const [tried, setTried] = useState(0);
  const [dir, setDir] = useState<"forward" | "back">("forward");
  const [result, setResult] = useState<FinishResult | null>(null);
  const [sending, startSending] = useTransition();
  const heading = useRef<HTMLHeadingElement>(null);
  const moved = useRef(false);

  // Pick up where the person left off. Read after the first paint, so the
  // server's markup and the browser's first render agree.
  useEffect(() => {
    const saved = restore(window.localStorage.getItem(STORAGE_KEY));
    if (saved.audience !== null || saved.at > 0) setStarted(true);
    setReady(true);
    setState(
      saved.audience === null && suggested !== null ? chooseAudience(saved, suggested) : saved,
    );
  }, [suggested]);
  useEffect(() => {
    if (state !== EMPTY) window.localStorage.setItem(STORAGE_KEY, save(state));
  }, [state]);

  // A new step: move focus to its title so a screen reader hears where it is.
  useEffect(() => {
    if (moved.current) heading.current?.focus({ preventScroll: true });
  }, [state.at, started]);

  const steps = state.audience === null ? null : stepsFor(state.audience);
  const step = steps?.[state.at];
  const stepId = step?.id ?? "who";
  const index = STEP_ORDER.indexOf(stepId);
  const last = steps !== null && state.at === steps.length - 1;
  const shown = step === undefined || tried === 0 ? [] : problems(step, state.answers);

  // After a failed Continue, take the person to the first thing to fix.
  // Keyed on the attempt, not on typing, so focus never jumps mid-word.
  const firstProblem = shown[0]?.key;
  useEffect(() => {
    if (tried === 0 || firstProblem === undefined) return;
    document
      .querySelector<HTMLElement>(`#q-${firstProblem} input, input#q-${firstProblem}`)
      ?.focus();
  }, [tried]);

  function go() {
    if (step === undefined) return;
    if (problems(step, state.answers).length > 0) {
      setTried((n) => n + 1);
      return;
    }
    setTried(0);
    if (!last) {
      moved.current = true;
      setDir("forward");
      setState(next(state));
      window.scrollTo({ top: 0 });
      return;
    }
    startSending(async () => {
      const r = await finishOnboarding(save(state));
      setResult(r);
      if (r.ok) window.localStorage.removeItem(STORAGE_KEY);
    });
  }

  if (result?.ok === true) return <Done result={result} />;
  if (!started && arrival !== null) {
    return (
      <Approved
        arrival={arrival}
        ready={ready}
        onStart={() => {
          moved.current = true;
          setStarted(true);
          window.scrollTo({ top: 0 });
        }}
      />
    );
  }

  return (
    <main className="wl" data-step={stepId}>
      <section className="wl-panel">
        <header className="wl-top">
          <Link href="/" className="wl-home" aria-label="àṣẹ home">
            <Wordmark />
          </Link>
          <Progress at={index} />
        </header>

        <form
          className="wl-form"
          noValidate
          onSubmit={(e) => {
            e.preventDefault();
            go();
          }}
        >
          <div key={stepId} className="wl-step" data-dir={dir}>
            <p className="wl-count" aria-hidden="true">
              {String(index + 1).padStart(2, "0")}
              <span> / {String(STEP_ORDER.length).padStart(2, "0")}</span>
            </p>
            <h1 id="wl-title" ref={heading} tabIndex={-1}>
              {step?.title ?? "Who is Àṣẹ working for?"}
            </h1>
            <p className="wl-lede">{lede(stepId, state.audience)}</p>

            {stepId === "who" ? (
              <fieldset className="wl-big" aria-labelledby="wl-title">
                {AUDIENCES.map((a, i) => (
                  <BigChoice
                    key={a.value}
                    name="audience"
                    index={i}
                    checked={state.audience === a.value}
                    icon={AUDIENCE_ICON[a.value]()}
                    label={a.label}
                    line={a.line}
                    onPick={() => {
                      setTried(0);
                      setState(chooseAudience(state, a.value));
                    }}
                  />
                ))}
              </fieldset>
            ) : (
              step?.questions.map((q) => (
                <Field
                  key={q.key}
                  q={q}
                  state={state}
                  error={shown.find((p) => p.key === q.key)?.message ?? null}
                  onChange={(v) => setState(answer(state, q.key, v))}
                />
              ))
            )}

            {result?.ok === false && (
              <p className="wl-error" role="alert">
                {result.message}
              </p>
            )}
          </div>

          <div className="wl-actions">
            {state.at > 0 && (
              <button
                type="button"
                className="wl-back"
                onClick={() => {
                  moved.current = true;
                  setDir("back");
                  setTried(0);
                  setState(back(state));
                }}
              >
                <BackIcon />
                Back
              </button>
            )}
            <button
              type="submit"
              className="wl-next"
              data-pending={sending}
              disabled={state.audience === null || sending}
            >
              <span>
                {last ? (sending ? "Setting up your workspace" : "Finish setup") : "Continue"}
              </span>
              {last ? (
                <Seal closed={sending} className="wl-next-seal" />
              ) : (
                <ArrowIcon className="wl-next-arrow" />
              )}
            </button>
          </div>

          {stepId === "who" && (
            <p className="wl-dev">
              Building on Àṣẹ? <Link href="/developers">Request API access</Link>
            </p>
          )}
        </form>
      </section>

      <WelcomePreview state={state} />
    </main>
  );
}

function Progress({ at }: { at: number }) {
  return (
    <ol className="wl-progress" aria-label="Setup steps">
      {STEP_ORDER.map((id, i) => (
        <li
          key={id}
          data-state={i < at ? "done" : i === at ? "now" : "next"}
          aria-current={i === at ? "step" : undefined}
        >
          <span className="wl-progress-bar" />
          <span className="wl-progress-label">{STEP_LABEL[id]}</span>
        </li>
      ))}
    </ol>
  );
}

/** A large choice with a drawing, a name and one line: screens 39 and 44. */
function BigChoice({
  name,
  index,
  checked,
  icon,
  label,
  line,
  onPick,
}: {
  name: string;
  index: number;
  checked: boolean;
  icon: ReactNode;
  label: string;
  line: string;
  onPick: () => void;
}) {
  return (
    <label className="wl-big-choice" style={{ "--i": index } as React.CSSProperties}>
      <input type="radio" name={name} checked={checked} onChange={onPick} />
      <span className="wl-big-well">{icon}</span>
      <span className="wl-big-text">
        <span className="wl-big-label">{label}</span>
        <span className="wl-big-line">{line}</span>
      </span>
      <span className="wl-big-mark" aria-hidden="true" />
    </label>
  );
}

function Err({ id, error }: { id: string; error: string | null }) {
  if (error === null) return null;
  return (
    <p id={`${id}-error`} className="wl-error" role="alert">
      {error}
    </p>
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
  const described = error === null ? undefined : `${id}-error`;

  if (q.kind === "one" && q.key === "powerMode") {
    return (
      <fieldset id={id} className="wl-big wl-big--rows" aria-describedby={described}>
        <legend className="visually-hidden">{q.label}</legend>
        {q.choices.map((ch, i) => (
          <BigChoice
            key={ch.value}
            name={id}
            index={i}
            checked={v === ch.value}
            icon={POWER_ICON[ch.value]?.()}
            label={ch.label}
            line={POWER_LINES[ch.value] ?? ""}
            onPick={() => onChange(ch.value)}
          />
        ))}
        <Err id={id} error={error} />
      </fieldset>
    );
  }

  switch (q.kind) {
    case "text":
      return (
        <div className="wl-field">
          <input
            id={id}
            maxLength={q.max}
            placeholder=" "
            autoComplete="off"
            value={typeof v === "string" ? v : ""}
            aria-invalid={error !== null}
            aria-describedby={described}
            onChange={(e) => onChange(e.target.value)}
          />
          <label htmlFor={id}>
            {q.label}
            {q.optional === true && <span className="wl-optional"> optional</span>}
          </label>
          {q.key === "quietHours" && error === null && (
            <p className="wl-hint">For example 22:00 to 07:00. Nothing is paid in these hours.</p>
          )}
          <Err id={id} error={error} />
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
          error={error}
        />
      );
    case "yesNo":
      return (
        <fieldset id={id} className="wl-group" aria-describedby={described}>
          <legend>{q.label}</legend>
          <div className="wl-chips">
            {([true, false] as const).map((b) => (
              <label key={String(b)} className="wl-chip">
                <input type="radio" name={id} checked={v === b} onChange={() => onChange(b)} />
                <Tick />
                {b ? "Yes" : "No"}
              </label>
            ))}
          </div>
          <Err id={id} error={error} />
        </fieldset>
      );
    case "one":
    case "many": {
      const picked = isList(v) ? v : [];
      const one = q.kind === "one";
      return (
        <fieldset id={id} className="wl-group" aria-describedby={described}>
          <legend>
            {q.label}
            {!one && <span className="wl-optional"> pick any</span>}
          </legend>
          <div className="wl-chips">
            {q.choices.map((ch) => (
              <label key={ch.value} className="wl-chip">
                <input
                  type={one ? "radio" : "checkbox"}
                  name={id}
                  checked={one ? v === ch.value : picked.includes(ch.value)}
                  onChange={() =>
                    onChange(
                      one
                        ? ch.value
                        : picked.includes(ch.value)
                          ? picked.filter((p) => p !== ch.value)
                          : [...picked, ch.value],
                    )
                  }
                />
                <Tick />
                {ch.label}
              </label>
            ))}
          </div>
          <Err id={id} error={error} />
        </fieldset>
      );
    }
    case "list":
      return (
        <ListField
          id={id}
          label={q.label}
          item={q.item}
          items={isList(v) ? v : []}
          error={error}
          onChange={onChange}
        />
      );
  }
}

/**
 * Names or emails, one at a time: type, press Enter, and it becomes a chip.
 * A comma or a pasted list splits the same way.
 */
function ListField({
  id,
  label,
  item,
  items,
  error,
  onChange,
}: {
  id: string;
  label: string;
  item: "name" | "email";
  items: readonly string[];
  error: string | null;
  onChange: (v: string[]) => void;
}) {
  const [draft, setDraft] = useState("");
  const input = useRef<HTMLInputElement>(null);

  function add(text: string) {
    const parts = text
      .split(item === "email" ? /[\n,;\s]+/ : /[\n,;]+/)
      .map((p) => p.trim())
      .filter((p, i, all) => p !== "" && !items.includes(p) && all.indexOf(p) === i);
    if (parts.length > 0) onChange([...items, ...parts]);
    setDraft("");
  }

  return (
    <div className="wl-field wl-list" data-filled={items.length > 0 || draft !== ""}>
      <div className="wl-list-box" onClick={() => input.current?.focus()}>
        {items.length > 0 && (
          <ul className="wl-tokens" aria-label={label}>
            {items.map((t) => (
              <li key={t} className="wl-token">
                <span>{t}</span>
                <button
                  type="button"
                  aria-label={`Remove ${t}`}
                  onClick={(e) => {
                    e.stopPropagation();
                    onChange(items.filter((i) => i !== t));
                  }}
                >
                  <RemoveIcon />
                </button>
              </li>
            ))}
          </ul>
        )}
        <input
          ref={input}
          id={id}
          type={item === "email" ? "email" : "text"}
          placeholder=" "
          autoComplete="off"
          value={draft}
          aria-invalid={error !== null}
          aria-describedby={`${id}-hint${error === null ? "" : ` ${id}-error`}`}
          onChange={(e) => {
            const t = e.target.value;
            if (/[,;\n]/.test(t)) add(t);
            else setDraft(t);
          }}
          onKeyDown={(e) => {
            if (e.key === "Enter" && draft.trim() !== "") {
              e.preventDefault();
              add(draft);
            } else if (e.key === "Backspace" && draft === "" && items.length > 0) {
              onChange(items.slice(0, -1));
            }
          }}
          onBlur={() => {
            if (draft.trim() !== "") add(draft);
          }}
          onPaste={(e) => {
            const t = e.clipboardData.getData("text");
            if (/[,;\n]/.test(t)) {
              e.preventDefault();
              add(t);
            }
          }}
        />
        <label htmlFor={id}>{label}</label>
      </div>
      <p id={`${id}-hint`} className="wl-hint">
        {item === "email"
          ? "Press Enter after each email. Each person gets their own invite."
          : "Press Enter after each one. You can import a list later."}
      </p>
      <Err id={id} error={error} />
    </div>
  );
}

/** Typed in whole naira with commas added as you go; kept as kobo. */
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
  error: string | null;
}) {
  const [typed, setTyped] = useState(() =>
    typeof value === "string" && /^[1-9]\d{2,13}$/.test(value)
      ? BigInt(value.slice(0, -2)).toLocaleString("en-NG")
      : "",
  );
  return (
    <div className="wl-field wl-money">
      <input
        id={id}
        inputMode="numeric"
        placeholder=" "
        autoComplete="off"
        value={typed}
        aria-invalid={error !== null}
        aria-describedby={error === null ? undefined : `${id}-error`}
        onChange={(e) => {
          const digits = e.target.value.replace(/\D/g, "").replace(/^0+/, "").slice(0, 12);
          setTyped(digits === "" ? "" : BigInt(digits).toLocaleString("en-NG"));
          onChange(digits === "" ? "" : (nairaToMinor(digits) ?? "bad"));
        }}
      />
      <label htmlFor={id}>
        {label}
        {optional && <span className="wl-optional"> optional</span>}
      </label>
      <span className="wl-money-mark" aria-hidden="true">
        ₦
      </span>
      <Err id={id} error={error} />
    </div>
  );
}

/** What each step asks, in the order setup asks it. */
const STEP_LINE: Record<(typeof STEP_ORDER)[number], string> = {
  who: "Who Àṣẹ works for",
  about: "A little about you",
  payFor: "What you pay for",
  power: "How much the agent may do alone",
  approves: "Who approves payments",
};

/**
 * Screen 19: the welcome after the sandbox request is approved. The seal
 * closes once, the way it does on an approval, and the five steps ahead are
 * named so nothing that follows is a surprise.
 */
function Approved({
  arrival,
  ready,
  onStart,
}: {
  arrival: Arrival;
  ready: boolean;
  onStart: () => void;
}) {
  const [closed, setClosed] = useState(false);
  useEffect(() => {
    const t = window.setTimeout(() => setClosed(true), 320);
    return () => window.clearTimeout(t);
  }, []);
  return (
    <main className="wl wl--done wl--approved" data-ready={ready}>
      <section className="wl-panel">
        <header className="wl-top">
          <Link href="/" className="wl-home" aria-label="àṣẹ home">
            <Wordmark />
          </Link>
        </header>
        <div className="wl-step wl-done wl-approved">
          <Seal closed={closed} className="wl-approved-seal" />
          <p className="wl-approved-eyebrow">
            {arrival.approvedOn === null
              ? "Your sandbox is open"
              : `Sandbox approved · ${arrival.approvedOn}`}
          </p>
          <h1>Welcome to Àṣẹ</h1>
          <p className="wl-lede">
            {arrival.workspace} starts in the sandbox. It&apos;s free, and no real money moves while
            you try things out.
          </p>
          <h2 className="wl-approved-label">Five short steps to set it up</h2>
          <ol className="wl-approved-steps">
            {STEP_ORDER.map((id, i) => (
              <li key={id} style={{ "--i": i } as React.CSSProperties}>
                <span className="wl-approved-n" aria-hidden="true">
                  {String(i + 1).padStart(2, "0")}
                </span>
                {STEP_LINE[id]}
              </li>
            ))}
          </ol>
          <button type="button" className="wl-next" onClick={onStart}>
            <span>Set up your workspace</span>
            <ArrowIcon className="wl-next-arrow" />
          </button>
        </div>
      </section>
    </main>
  );
}

function Done({ result }: { result: Extract<FinishResult, { ok: true }> }) {
  return (
    <main className="wl wl--done">
      <section className="wl-panel">
        <header className="wl-top">
          <Link href="/" className="wl-home" aria-label="àṣẹ home">
            <Wordmark />
          </Link>
        </header>
        <div className="wl-step wl-done">
          <Seal closed className="wl-done-seal" />
          <h1>Your workspace is ready</h1>
          {result.invited.length > 0 ? (
            <>
              <p className="wl-lede">
                Send each person their own link. It works once, and you won&apos;t see it here
                again.
              </p>
              <ul className="wl-invites">
                {result.invited.map((i, n) => (
                  <li key={i.email} style={{ "--i": n } as React.CSSProperties}>
                    <span className="wl-invite-email">{i.email}</span>
                    <code>{i.link}</code>
                    <CopyButton text={i.link} />
                  </li>
                ))}
              </ul>
            </>
          ) : null}
          <p className="wl-lede">
            {result.limitsApplied
              ? "Your limits are on. Your agent can pay the people you save under Payees, and the first payment to each one waits for you. You can change all of this under Rules."
              : "Your answers are saved. Add an agent, then set its limits under Rules."}
          </p>
          {result.notInvited.map((n) => (
            <p key={n.email} className="wl-error" role="alert">
              {n.email}: {n.message}
            </p>
          ))}
          <Link className="wl-next" href="/app">
            <span>Go to your home</span>
            <ArrowIcon className="wl-next-arrow" />
          </Link>
        </div>
      </section>
    </main>
  );
}
