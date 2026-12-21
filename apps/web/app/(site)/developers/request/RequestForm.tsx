"use client";

import Link from "next/link";
import { useActionState, useState } from "react";
import { requestApiAccess, type RequestField, type RequestState } from "./actions";

const START: RequestState = { sent: false, error: null, field: null, email: null };

const BANDS = [
  { value: "under_100", label: "Under 100", bars: 1 },
  { value: "100_to_1000", label: "100 to 1,000", bars: 2 },
  { value: "1000_to_10000", label: "1,000 to 10,000", bars: 3 },
  { value: "over_10000", label: "Over 10,000", bars: 4 },
] as const;

const FRAMEWORKS = [
  "Claude Agent SDK",
  "OpenAI Agents SDK",
  "LangGraph",
  "Vercel AI SDK",
  "CrewAI",
  "Mastra",
  "My own code",
];

/** Screen 52, the form and the receipt that replaces it once sent. */
export function RequestForm() {
  const [state, action, pending] = useActionState(requestApiAccess, START);
  // Held here, not in the inputs, because React resets a form after its action
  // returns, and an error must not wipe what the person typed.
  const [v, setV] = useState({
    name: "",
    email: "",
    company: "",
    purpose: "",
    framework: "",
    band: "",
    callbackUrl: "",
  });
  const set = (k: keyof typeof v) => (e: { target: { value: string } }) =>
    setV((old) => ({ ...old, [k]: e.target.value }));
  const bad = (f: RequestField) => state.field === f;

  if (state.sent) {
    return (
      <div className="rq-done" role="status">
        <svg className="rq-seal" viewBox="0 0 100 100" aria-hidden="true">
          <circle className="rq-seal-ring" cx="50" cy="50" r="40" pathLength={100} />
          <path className="rq-seal-tick" d="M34 51 L45 62 L67 39" pathLength={100} />
        </svg>
        <h2>Your request is in.</h2>
        <p>
          A person reads every request. If it is approved, we write to{" "}
          <strong>{state.email}</strong> with your sandbox and how to make your first key.
        </p>
        <p className="muted">
          Nothing here moves real money. While you wait, the <Link href="/docs">API reference</Link>{" "}
          shows every call.
        </p>
      </div>
    );
  }

  return (
    <form className="signin-form rq-form" action={action} noValidate>
      <div className="rq-pair">
        <div className="signin-field">
          <input
            id="rq-name"
            value={v.name}
            onChange={set("name")}
            name="name"
            autoComplete="name"
            required
            maxLength={120}
            placeholder=" "
            aria-invalid={bad("name")}
          />
          <label htmlFor="rq-name">Your name</label>
        </div>
        <div className="signin-field">
          <input
            id="rq-email"
            value={v.email}
            onChange={set("email")}
            name="email"
            type="email"
            autoComplete="email"
            required
            maxLength={254}
            placeholder=" "
            aria-invalid={bad("email")}
          />
          <label htmlFor="rq-email">Work email</label>
        </div>
      </div>
      <div className="signin-field">
        <input
          id="rq-company"
          value={v.company}
          onChange={set("company")}
          name="company"
          autoComplete="organization"
          maxLength={120}
          placeholder=" "
          aria-invalid={bad("company")}
        />
        <label htmlFor="rq-company">Company (optional)</label>
      </div>
      <div className="signin-field">
        <textarea
          id="rq-purpose"
          value={v.purpose}
          onChange={set("purpose")}
          name="purpose"
          required
          maxLength={1000}
          rows={4}
          placeholder=" "
          aria-invalid={bad("purpose")}
          aria-describedby="rq-purpose-hint"
        />
        <label htmlFor="rq-purpose">What are you building?</label>
      </div>
      <p id="rq-purpose-hint" className="access-hint">
        What your agent will pay for, and who for. One or two sentences is enough.
      </p>
      <div className="signin-field">
        <input
          id="rq-framework"
          value={v.framework}
          onChange={set("framework")}
          name="framework"
          list="rq-frameworks"
          required
          maxLength={120}
          placeholder=" "
          autoComplete="off"
          aria-invalid={bad("framework")}
        />
        <label htmlFor="rq-framework">Which agent or framework?</label>
        <datalist id="rq-frameworks">
          {FRAMEWORKS.map((f) => (
            <option key={f} value={f} />
          ))}
        </datalist>
      </div>

      <fieldset className="rq-bands" aria-invalid={bad("monthlyPayments")}>
        <legend>Payments a month, roughly</legend>
        <div className="rq-band-row">
          {BANDS.map((b) => (
            <label key={b.value} className="rq-band">
              <input
                type="radio"
                name="monthlyPayments"
                value={b.value}
                required
                checked={v.band === b.value}
                onChange={set("band")}
                // A controlled radio keeps the default it had at mount, so the
                // form reset would clear it; keep the default in step.
                ref={(el) => {
                  if (el === null) return;
                  el.defaultChecked = v.band === b.value;
                  el.checked = v.band === b.value;
                }}
              />
              <svg viewBox="0 0 24 16" aria-hidden="true" className="rq-bars">
                {[0, 1, 2, 3].map((i) => (
                  <rect
                    key={i}
                    x={i * 6 + 1}
                    y={12 - i * 3.5}
                    width="4"
                    height={4 + i * 3.5}
                    rx="1"
                    className={i < b.bars ? "on" : "off"}
                    style={{ transitionDelay: `${i * 40}ms` }}
                  />
                ))}
              </svg>
              <span>{b.label}</span>
            </label>
          ))}
        </div>
      </fieldset>

      <div className="signin-field">
        <input
          id="rq-callback"
          value={v.callbackUrl}
          onChange={set("callbackUrl")}
          name="callbackUrl"
          type="url"
          inputMode="url"
          maxLength={2000}
          placeholder=" "
          autoComplete="off"
          aria-invalid={bad("callbackUrl")}
          aria-describedby="rq-callback-hint"
        />
        <label htmlFor="rq-callback">Callback address (optional)</label>
      </div>
      <p id="rq-callback-hint" className="access-hint">
        An https address for webhooks later. We only keep it with your request; nothing calls it
        until you add a webhook in your dashboard.
      </p>

      {state.error !== null && (
        <p className="signin-error" role="alert">
          {state.error}
        </p>
      )}

      <button type="submit" className="signin-submit" disabled={pending}>
        <span>{pending ? "Sending your request" : "Request API access"}</span>
        <svg className="signin-submit-seal" viewBox="0 0 100 100" aria-hidden="true">
          <circle className="ring" cx="50" cy="50" r="38" pathLength={100} />
          <circle className="dot" cx="50" cy="50" r="9" />
        </svg>
      </button>
      <p className="access-hint rq-fine">
        Sandbox only, with fake money. We use your email only to answer this request.
      </p>
    </form>
  );
}
