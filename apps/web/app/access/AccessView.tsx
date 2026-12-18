"use client";

import Link from "next/link";
import { useActionState } from "react";
import { Wordmark } from "../_components/Wordmark";
import { SealPanel } from "../sign-in/SealPanel";
import { askForAccess, type AccessState } from "./actions";

/**
 *   form      no request yet, or they may ask again
 *   waiting   a request is with a person
 *   rejected  not approved; `detail` is the day they may ask again
 *   ended     approved once, but the sandbox was removed
 *   error     the API could not be read; `detail` says why
 */
export type AccessStage = "form" | "waiting" | "rejected" | "ended" | "error";

const START: AccessState = { sent: false, error: null, field: null };

/** The seal's stage for each state, read by signin.css. */
const SEAL = {
  form: "idle",
  typing: "focus",
  pending: "pending",
  waiting: "pending",
  rejected: "error",
  ended: "error",
  error: "error",
} as const;

const CAPTION: Record<keyof typeof SEAL, string> = {
  form: "The seal is open.",
  typing: "Tell us what you will build.",
  pending: "Sending your request.",
  waiting: "With a person now.",
  rejected: "Not this time.",
  ended: "Your sandbox has closed.",
  error: "Not yet.",
};

export function AccessView({
  stage,
  email,
  detail,
  askedOn,
  name = "",
  building = "",
}: {
  stage: AccessStage;
  /** Filled in from sign-up; the person can change both. */
  name?: string;
  building?: string;
  email: string | null;
  detail: string | null;
  askedOn: string | null;
}) {
  const [state, action, pending] = useActionState(askForAccess, START);
  const shown: AccessStage = state.sent ? "waiting" : stage;
  const seal: keyof typeof SEAL = pending
    ? "pending"
    : shown === "form" && state.error !== null
      ? "error"
      : shown;

  return (
    <main className="signin" data-stage={SEAL[seal]}>
      <section className="signin-panel" aria-labelledby="access-title">
        <Link href="/" className="signin-home" aria-label="àṣẹ home">
          <Wordmark />
        </Link>

        <div className="signin-body">
          {shown === "form" && (
            <>
              <h1 id="access-title">Ask for sandbox access</h1>
              <p className="signin-lede">
                Three questions. A person reads every request, and your sandbox is ready the moment
                it is approved.
              </p>
              <form className="signin-form" action={action} noValidate>
                <div className="signin-field">
                  <input
                    id="name"
                    name="name"
                    autoComplete="name"
                    required
                    maxLength={100}
                    placeholder=" "
                    defaultValue={name}
                    aria-invalid={state.field === "name"}
                  />
                  <label htmlFor="name">Your name</label>
                </div>
                <div className="signin-field">
                  <textarea
                    id="building"
                    name="building"
                    required
                    maxLength={500}
                    rows={4}
                    placeholder=" "
                    defaultValue={building}
                    aria-invalid={state.field === "building"}
                    aria-describedby="building-hint"
                  />
                  <label htmlFor="building">What will your agent pay for?</label>
                </div>
                <p id="building-hint" className="access-hint">
                  One or two sentences. It becomes your sandbox mandate&apos;s purpose, so the
                  intent check has something real to judge against.
                </p>
                <div className="signin-field">
                  <input
                    id="company"
                    name="company"
                    autoComplete="organization"
                    maxLength={100}
                    placeholder=" "
                    aria-invalid={state.field === "company"}
                  />
                  <label htmlFor="company">Company (optional)</label>
                </div>

                {state.error !== null && (
                  <p className="signin-error" role="alert">
                    {state.error}
                  </p>
                )}

                <button type="submit" className="signin-submit" disabled={pending}>
                  <span>{pending ? "Sending your request" : "Ask for access"}</span>
                  <svg className="signin-submit-seal" viewBox="0 0 100 100" aria-hidden="true">
                    <circle className="ring" cx="50" cy="50" r="38" pathLength={100} />
                    <circle className="dot" cx="50" cy="50" r="9" />
                  </svg>
                </button>
              </form>
            </>
          )}

          {shown === "waiting" && (
            <div role="status">
              <h1 id="access-title">Your request is waiting</h1>
              <p className="signin-lede">
                A person reads it next. Once it is approved, sign in again and your sandbox key is
                one tap away.
              </p>
              <Ticket
                rows={[
                  ["From", email ?? "your account"],
                  ["Asked", state.sent ? "Just now" : (askedOn ?? "")],
                  ["Status", "With a person"],
                ]}
              />
            </div>
          )}

          {shown === "rejected" && (
            <div role="status">
              <h1 id="access-title">Your request was not approved</h1>
              <p className="signin-lede">
                You can ask again from {detail}. Telling us more about what your agent will pay for
                helps.
              </p>
            </div>
          )}

          {shown === "ended" && (
            <div role="status">
              <h1 id="access-title">Your sandbox has closed</h1>
              <p className="signin-lede">
                The Àṣẹ team removed this account&apos;s sandbox access. Your sandbox&apos;s
                receipts are kept.
              </p>
            </div>
          )}

          {shown === "error" && (
            <div role="alert">
              <h1 id="access-title">We could not load your account</h1>
              <p className="signin-lede">{detail}</p>
              <Link href="/access" className="signin-link">
                Try again
              </Link>
            </div>
          )}

          <form action="/auth/sign-out" method="post" className="signin-again">
            <button type="submit" className="signin-link">
              Sign out
            </button>
          </form>
        </div>

        <p className="signin-foot">
          Read the <Link href="/docs">docs</Link> while you wait. The sandbox uses fake money only.
        </p>
      </section>

      <SealPanel caption={CAPTION[seal]} />
    </main>
  );
}

function Ticket({ rows }: { rows: ReadonlyArray<readonly [string, string]> }) {
  return (
    <div className="signin-stub">
      <svg className="signin-stub-edge" viewBox="0 0 320 10" preserveAspectRatio="none">
        <path d="M0 10 L0 4 L8 0 L16 4 L24 0 L32 4 L40 0 L48 4 L56 0 L64 4 L72 0 L80 4 L88 0 L96 4 L104 0 L112 4 L120 0 L128 4 L136 0 L144 4 L152 0 L160 4 L168 0 L176 4 L184 0 L192 4 L200 0 L208 4 L216 0 L224 4 L232 0 L240 4 L248 0 L256 4 L264 0 L272 4 L280 0 L288 4 L296 0 L304 4 L312 0 L320 4 L320 10 Z" />
      </svg>
      <dl>
        {rows.map(([k, v]) => (
          <div key={k}>
            <dt>{k}</dt>
            <dd>{v}</dd>
          </div>
        ))}
      </dl>
      <svg className="signin-stub-seal" viewBox="0 0 100 100" aria-hidden="true">
        <circle cx="50" cy="50" r="40" />
        <circle cx="50" cy="50" r="7" />
      </svg>
    </div>
  );
}
