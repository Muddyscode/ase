"use client";

import Link from "next/link";
import { useActionState, useState, type ReactNode } from "react";
import { Wordmark } from "../_components/Wordmark";
import { EMAIL, WANTS_MAX, type Kind } from "../_lib/sign-up";
import { SealPanel } from "../sign-in/SealPanel";
import { BusinessIcon, FounderIcon, HouseholdIcon } from "../welcome/_components/WelcomeIcons";
import { AUDIENCES } from "../welcome/_lib/copy";
import { signUp, type SignUpState } from "./actions";

const START: SignUpState = {
  sent: false,
  email: "",
  error: null,
  field: null,
};

const ICON: Record<Kind, () => ReactNode> = {
  founder: FounderIcon,
  business: BusinessIcon,
  household: HouseholdIcon,
};

/** The same stages the sign-in seal reads (see SignInView). */
type Stage = "idle" | "focus" | "ready" | "pending" | "sent" | "error";

const CAPTION: Record<Stage, string> = {
  idle: "The seal is open.",
  focus: "Tell us a little.",
  ready: "Ready when you are.",
  pending: "Asking for your link.",
  sent: "Sealed. The link is yours.",
  error: "Not yet.",
};

export function SignUpView({ source }: { source: string | null }) {
  const [state, action, pending] = useActionState(signUp, START);
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [kind, setKind] = useState<string>("");
  const [wants, setWants] = useState("");
  const [focused, setFocused] = useState(false);
  // The answer the person has moved past, compared by identity (as on sign-in).
  const [dismissed, setDismissed] = useState<SignUpState | null>(null);

  const live = dismissed !== state;
  const showSent = state.sent && live;
  const error = live ? state.error : null;
  const field = live ? state.field : null;
  const ready =
    name.trim() !== "" && EMAIL.test(email.trim()) && kind !== "" && wants.trim() !== "";

  const stage: Stage = pending
    ? "pending"
    : showSent
      ? "sent"
      : error !== null
        ? "error"
        : ready
          ? "ready"
          : focused
            ? "focus"
            : "idle";

  const touch = () => {
    if (error !== null) setDismissed(state);
  };

  return (
    <main className="signin su" data-stage={stage}>
      <section className="signin-panel" aria-labelledby="signup-title">
        <Link href="/" className="signin-home" aria-label="àṣẹ home">
          <Wordmark />
        </Link>

        <div className="signin-body">
          {showSent ? (
            <div className="signin-sent" role="status">
              <h1 id="signup-title">Check your email</h1>
              <p className="signin-lede">
                A link is on its way to <span className="signin-address">{state.email}</span>. Open
                it on this device, and your sandbox request will be filled in for you to send.
              </p>
              <div className="signin-again">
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
              <h1 id="signup-title">Start with Àṣẹ</h1>
              <p className="signin-lede">
                Four answers and a link by email. A person reads every sandbox request.
              </p>

              <form
                className="signin-form"
                action={action}
                noValidate
                onFocus={() => setFocused(true)}
                onBlur={() => setFocused(false)}
              >
                {source !== null && <input type="hidden" name="source" value={source} />}

                <div className="signin-field">
                  <input
                    id="name"
                    name="name"
                    autoComplete="name"
                    required
                    maxLength={100}
                    placeholder=" "
                    value={name}
                    onChange={(e) => {
                      setName(e.target.value);
                      touch();
                    }}
                    aria-invalid={field === "name"}
                  />
                  <label htmlFor="name">Your name</label>
                </div>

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
                    onChange={(e) => {
                      setEmail(e.target.value);
                      touch();
                    }}
                    aria-invalid={field === "email"}
                  />
                  <label htmlFor="email">Work email</label>
                  <svg className="signin-check" viewBox="0 0 20 20" aria-hidden="true">
                    <path d="M5 10.5 L8.5 14 L15 6.5" pathLength={1} />
                  </svg>
                </div>

                <fieldset className="su-kinds" aria-invalid={field === "kind"}>
                  <legend>Who will Àṣẹ work for?</legend>
                  {AUDIENCES.map((a, i) => (
                    <label
                      key={a.value}
                      className="su-kind"
                      style={{ "--i": i } as React.CSSProperties}
                    >
                      <input
                        type="radio"
                        name="kind"
                        value={a.value}
                        checked={kind === a.value}
                        // React resets a form after its action returns, and a
                        // controlled radio's default stays what it was at
                        // mount, so the choice would vanish on an error.
                        // Keep the default (and the box) in step with it.
                        ref={(el) => {
                          if (el === null) return;
                          el.defaultChecked = kind === a.value;
                          el.checked = kind === a.value;
                        }}
                        onChange={() => {
                          setKind(a.value);
                          touch();
                        }}
                      />
                      <span className="su-kind-well">{ICON[a.value]()}</span>
                      <span className="su-kind-label">{a.label}</span>
                    </label>
                  ))}
                </fieldset>

                <div className="signin-field">
                  <textarea
                    id="wants"
                    name="wants"
                    required
                    maxLength={WANTS_MAX}
                    rows={3}
                    placeholder=" "
                    value={wants}
                    onChange={(e) => {
                      setWants(e.target.value);
                      touch();
                    }}
                    aria-invalid={field === "wants"}
                    aria-describedby="wants-hint"
                  />
                  <label htmlFor="wants">What should an agent pay for?</label>
                </div>
                <p id="wants-hint" className="access-hint">
                  For example: cloud bills and the office internet, or rent and school fees.
                </p>

                {error !== null && (
                  <p className="signin-error" role="alert">
                    {error}
                  </p>
                )}

                <button type="submit" className="signin-submit" disabled={pending}>
                  <span>{pending ? "Sending your link" : "Create my account"}</span>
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
          Already have an account? <Link href="/sign-in">Sign in</Link>
        </p>
      </section>

      <SealPanel caption={CAPTION[stage]} />
    </main>
  );
}
