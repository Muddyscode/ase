"use client";

import Link from "next/link";
import { useActionState, useState } from "react";
import { Wordmark } from "../_components/Wordmark";
import { sendMagicLink, type SignInState } from "./actions";

const START: SignInState = { sent: false, email: "", error: null };

/** Same shape the server checks; here it only decides how far the seal closes. */
const EMAIL = /^[^\s@]{1,64}@[^\s@]{1,255}\.[^\s@]{2,}$/;

/**
 * Where the page is, in one word. The seal on the right, the button's small
 * seal and the caption all read it from `data-stage`, so they move together.
 *   idle     open ring, breathing
 *   focus    the ring narrows: someone is here
 *   ready    a valid address: the ring leans closed
 *   pending  the open ring turns while the link is asked for
 *   sent     the ring closes and the vermilion dot drops in
 *   error    the ring goes ash and shakes once
 */
type Stage = "idle" | "focus" | "ready" | "pending" | "sent" | "error";

const CAPTION: Record<Stage, string> = {
  idle: "The seal is open.",
  focus: "Waiting for your address.",
  ready: "Ready when you are.",
  pending: "Asking for your link.",
  sent: "Sealed. The link is yours.",
  error: "Not yet.",
};

function sentAt(): string {
  return new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
}

export function SignInView({ next, problem }: { next: string; problem: string | null }) {
  const [state, action, pending] = useActionState(sendMagicLink, START);
  const [email, setEmail] = useState("");
  const [focused, setFocused] = useState(false);
  // The answer the person has moved past ("use a different email", or typing
  // after an error). Compared by identity, so a new answer always shows.
  const [dismissed, setDismissed] = useState<SignInState | null>(null);
  const [time, setTime] = useState("");

  const live = dismissed !== state;
  const showSent = state.sent && live;
  const error = live ? (state.error ?? (state === START ? problem : null)) : null;
  const valid = EMAIL.test(email.trim());

  const stage: Stage = pending
    ? "pending"
    : showSent
      ? "sent"
      : error !== null
        ? "error"
        : valid
          ? "ready"
          : focused
            ? "focus"
            : "idle";

  const onEmail = (value: string) => {
    setEmail(value);
    if (error !== null) setDismissed(state);
  };

  return (
    <main className="signin" data-stage={stage}>
      <section className="signin-panel" aria-labelledby="signin-title">
        <Link href="/" className="signin-home" aria-label="àṣẹ home">
          <Wordmark />
        </Link>

        <div className="signin-body">
          {showSent ? (
            <div className="signin-sent" role="status">
              <h1 id="signin-title">Check your email</h1>
              <p className="signin-lede">
                If <span className="signin-address">{state.email}</span> has an Àṣẹ account, a
                sign-in link is on its way. Open it on this device.
              </p>

              <div className="signin-stub" aria-hidden="true">
                <svg className="signin-stub-edge" viewBox="0 0 320 10" preserveAspectRatio="none">
                  <path d="M0 10 L0 4 L8 0 L16 4 L24 0 L32 4 L40 0 L48 4 L56 0 L64 4 L72 0 L80 4 L88 0 L96 4 L104 0 L112 4 L120 0 L128 4 L136 0 L144 4 L152 0 L160 4 L168 0 L176 4 L184 0 L192 4 L200 0 L208 4 L216 0 L224 4 L232 0 L240 4 L248 0 L256 4 L264 0 L272 4 L280 0 L288 4 L296 0 L304 4 L312 0 L320 4 L320 10 Z" />
                </svg>
                <dl>
                  <div>
                    <dt>To</dt>
                    <dd>{state.email}</dd>
                  </div>
                  <div>
                    <dt>Link</dt>
                    <dd>Works once</dd>
                  </div>
                  <div>
                    <dt>Sent</dt>
                    <dd>{time}</dd>
                  </div>
                </dl>
                <svg className="signin-stub-seal" viewBox="0 0 100 100">
                  <circle cx="50" cy="50" r="40" />
                  <circle cx="50" cy="50" r="7" />
                </svg>
              </div>

              <div className="signin-again">
                <form
                  action={(form) => {
                    setTime(sentAt());
                    action(form);
                  }}
                >
                  <input type="hidden" name="next" value={next} />
                  <input type="hidden" name="email" value={state.email} />
                  <button type="submit" className="signin-link">
                    Send it again
                  </button>
                </form>
                <button
                  type="button"
                  className="signin-link"
                  onClick={() => {
                    setDismissed(state);
                    setEmail("");
                  }}
                >
                  Use a different email
                </button>
              </div>
            </div>
          ) : (
            <>
              <h1 id="signin-title">Sign in to approve</h1>
              <p className="signin-lede">We email you a link. No password to remember.</p>

              <form
                className="signin-form"
                action={(form) => {
                  setTime(sentAt());
                  action(form);
                }}
                noValidate
              >
                <input type="hidden" name="next" value={next} />
                <div className="signin-field">
                  <input
                    id="email"
                    name="email"
                    type="email"
                    inputMode="email"
                    autoComplete="email"
                    autoCapitalize="none"
                    spellCheck={false}
                    required
                    placeholder=" "
                    value={email}
                    onChange={(e) => onEmail(e.target.value)}
                    onFocus={() => setFocused(true)}
                    onBlur={() => setFocused(false)}
                    aria-invalid={error !== null}
                    aria-describedby={error === null ? undefined : "signin-error"}
                  />
                  <label htmlFor="email">Work email</label>
                  <svg className="signin-check" viewBox="0 0 20 20" aria-hidden="true">
                    <path d="M5 10.5 L8.5 14 L15 6.5" pathLength={1} />
                  </svg>
                </div>

                {error !== null && (
                  <p id="signin-error" className="signin-error" role="alert">
                    {error}
                  </p>
                )}

                <button type="submit" className="signin-submit" disabled={pending}>
                  <span>{pending ? "Sending your link" : "Email me a sign-in link"}</span>
                  <svg className="signin-submit-seal" viewBox="0 0 100 100" aria-hidden="true">
                    <circle className="ring" cx="50" cy="50" r="38" pathLength={100} />
                    <circle className="dot" cx="50" cy="50" r="9" />
                  </svg>
                </button>
              </form>
            </>
          )}
        </div>

        <p className="signin-foot">
          New to Àṣẹ? Accounts are by invitation while it is in sandbox.
        </p>
      </section>

      <aside className="signin-art" aria-hidden="true">
        <p className="signin-meaning-label">
          <Wordmark /> <span>Yoruba</span>
        </p>
        <p className="signin-meaning">The authority to make a thing happen.</p>

        <div className="signin-seal-wrap">
          <svg className="signin-seal" viewBox="0 0 200 200">
            <circle className="ripple ripple-1" cx="100" cy="100" r="80" />
            <circle className="ripple ripple-2" cx="100" cy="100" r="80" />
            <g className="dial">
              {Array.from({ length: 60 }, (_, i) => (
                <line
                  key={i}
                  x1="100"
                  y1="6"
                  x2="100"
                  y2={i % 5 === 0 ? "14" : "10"}
                  transform={`rotate(${i * 6} 100 100)`}
                />
              ))}
            </g>
            <g className="turn">
              <circle className="ring" cx="100" cy="100" r="72" pathLength={100} />
            </g>
            <circle className="dot" cx="100" cy="100" r="11" />
          </svg>
        </div>

        <div className="signin-art-foot">
          <p className="signin-caption">{CAPTION[stage]}</p>
          <p className="signin-creed">Your agents ask. You grant àṣẹ. Every payment is sealed.</p>
        </div>
      </aside>
    </main>
  );
}
