"use client";

import type { v1 } from "@ase/contracts";
import Link from "next/link";
import { useActionState, useEffect, useId, useState } from "react";
import { CheckIcon, CloseIcon } from "../../_components/Icons";
import { Wordmark } from "../../_components/Wordmark";
import { NEVER_WORDS, SCOPE_WORDS, centsToDollars } from "../../_lib/oauth-consent";
import { SealPanel } from "../../sign-in/SealPanel";
import { answerConsent, type ConsentState } from "./actions";

const START: ConsentState = { redirectTo: null, error: null, field: null, gone: false };

/** How long the "taking you back" moment shows before the browser leaves. */
const LEAVE_MS = 900;

type Props =
  | { kind: "ask"; request: v1.OAuthConsentResponse }
  | { kind: "gone" }
  | { kind: "error"; detail: string };

export function ConsentView(props: Props) {
  return (
    <main className="signin consent" data-stage={props.kind === "ask" ? "idle" : "error"}>
      <section className="signin-panel" aria-labelledby="consent-title">
        <Link href="/" className="signin-home" aria-label="àṣẹ home">
          <Wordmark />
        </Link>
        <div className="signin-body">
          {props.kind === "ask" ? (
            <Ask request={props.request} />
          ) : props.kind === "gone" ? (
            <Gone />
          ) : (
            <div role="alert">
              <h1 id="consent-title">We could not load this request</h1>
              <p className="signin-lede">{props.detail}</p>
            </div>
          )}
        </div>
        <p className="signin-foot">
          You can disconnect an agent at any time from <Link href="/app/agents">Agents</Link>.
        </p>
      </section>
      <SealPanel caption={props.kind === "ask" ? "An app is asking." : "Not now."} />
    </main>
  );
}

function Gone() {
  return (
    <div role="status">
      <h1 id="consent-title">This request is not waiting any more</h1>
      <p className="signin-lede">
        It ended, was answered, or waited longer than 10 minutes. Start again from the app.
      </p>
    </div>
  );
}

function Ask({ request }: { request: v1.OAuthConsentResponse }) {
  const [state, action, pending] = useActionState(answerConsent, START);
  const [answer, setAnswer] = useState<"allow" | "deny">("allow");
  const usable = request.workspaces.filter((w) => w.usable);
  const [workspace, setWorkspace] = useState(usable[0]?.id ?? "");
  const ids = { budget: useId(), cap: useId(), note: useId() };

  useEffect(() => {
    if (state.redirectTo === null) return;
    const to = state.redirectTo;
    const reduce = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    const t = window.setTimeout(() => window.location.assign(to), reduce ? 0 : LEAVE_MS);
    return () => window.clearTimeout(t);
  }, [state.redirectTo]);

  if (state.gone) return <Gone />;

  if (state.redirectTo !== null) {
    const allowed = answer === "allow";
    return (
      <div role="status" className="consent-done" data-answer={answer}>
        <svg className="consent-done-mark" viewBox="0 0 48 48" aria-hidden="true">
          <circle cx="24" cy="24" r="20" pathLength={100} />
          {allowed ? (
            <path d="M15 24.5l6 6 12-13" pathLength={100} />
          ) : (
            <path d="M17 17l14 14M31 17L17 31" pathLength={100} />
          )}
        </svg>
        <h1 id="consent-title">{allowed ? "Connected" : "Not connected"}</h1>
        <p className="signin-lede">
          Taking you back to <strong>{request.redirectHost}</strong>.
        </p>
      </div>
    );
  }

  const blocked = usable.length === 0;

  return (
    <>
      <p className="consent-eyebrow">Connect an agent</p>
      <h1 id="consent-title">
        <span className="consent-app">{request.clientName}</span> wants to pay from Àṣẹ
      </h1>
      <p className="signin-lede">
        That is the name the app gave itself, so we can&apos;t vouch for it. Where it sends you back
        is the part you can check.
      </p>

      <div className="consent-return" data-loopback={request.loopback}>
        <span className="consent-return-label">Sends you back to</span>
        <strong className="consent-return-host">{request.redirectHost}</strong>
        {request.loopback && (
          <p className="consent-warn" role="note">
            <WarnIcon />
            That is this computer, so nothing about the app can be checked. Go on only if you
            started this yourself, just now.
          </p>
        )}
      </div>

      <div className="consent-lists">
        <ul className="consent-can" aria-label="It can">
          {request.scopes.map((s, i) => (
            <li key={s} style={{ "--i": i } as React.CSSProperties}>
              <CheckIcon className="consent-icon" />
              {SCOPE_WORDS[s]}
            </li>
          ))}
        </ul>
        <ul className="consent-cannot" aria-label="It can never">
          {NEVER_WORDS.map((w, i) => (
            <li key={w} style={{ "--i": i + request.scopes.length } as React.CSSProperties}>
              <CloseIcon className="consent-icon" />
              {w}
            </li>
          ))}
        </ul>
      </div>

      <form className="signin-form consent-form" action={action} noValidate>
        <input type="hidden" name="request" value={request.requestId} />

        <fieldset className="consent-workspaces" aria-invalid={state.field === "workspace"}>
          <legend>Pays from</legend>
          {request.workspaces.length === 0 && (
            <p className="consent-empty">
              You don&apos;t own a workspace yet. Only a workspace&apos;s owner can connect an
              agent.
            </p>
          )}
          {request.workspaces.map((w) => (
            <label key={w.id} className="consent-ws" data-usable={w.usable}>
              <input
                type="radio"
                name="workspace"
                value={w.id}
                disabled={!w.usable}
                checked={workspace === w.id}
                onChange={() => setWorkspace(w.id)}
              />
              <span className="consent-ws-dot" aria-hidden="true" />
              <span className="consent-ws-name">{w.name}</span>
              <span className="consent-ws-kind" data-kind={w.kind}>
                {w.usable ? w.kind : w.kind === "live" ? "Live comes later" : "Closed"}
              </span>
            </label>
          ))}
        </fieldset>

        <div className="consent-limits">
          <Money
            id={ids.budget}
            name="budget"
            label="Monthly budget"
            start={centsToDollars(BigInt(request.defaults.monthlyBudget.minor))}
            invalid={state.field === "budget"}
            describedBy={ids.note}
          />
          <Money
            id={ids.cap}
            name="cap"
            label="Most per payment"
            start={centsToDollars(BigInt(request.defaults.paymentCap.minor))}
            invalid={state.field === "cap"}
            describedBy={ids.note}
          />
        </div>
        <p id={ids.note} className="access-hint consent-note">
          In US dollars, up to $10,000 a month. Every payment waits for a person until you raise the
          approval threshold on the rules screen.
        </p>

        {state.error !== null && (
          <p className="signin-error" role="alert">
            {state.error}
          </p>
        )}

        <div className="consent-actions">
          <button
            type="submit"
            name="answer"
            value="allow"
            className="signin-submit"
            disabled={pending || blocked}
            onClick={() => setAnswer("allow")}
          >
            <span>{pending && answer === "allow" ? "Connecting" : "Allow"}</span>
            <svg className="signin-submit-seal" viewBox="0 0 100 100" aria-hidden="true">
              <circle className="ring" cx="50" cy="50" r="38" pathLength={100} />
              <circle className="dot" cx="50" cy="50" r="9" />
            </svg>
          </button>
          <button
            type="submit"
            name="answer"
            value="deny"
            className="consent-deny"
            disabled={pending}
            formNoValidate
            onClick={() => setAnswer("deny")}
          >
            {pending && answer === "deny" ? "Saying no" : "Don't allow"}
          </button>
        </div>
      </form>

      <Expiry at={request.expiresAt} />
    </>
  );
}

function Money({
  id,
  name,
  label,
  start,
  invalid,
  describedBy,
}: {
  id: string;
  name: string;
  label: string;
  start: string;
  invalid: boolean;
  describedBy: string;
}) {
  return (
    <div className="signin-field consent-money">
      <span className="consent-dollar" aria-hidden="true">
        $
      </span>
      <input
        id={id}
        name={name}
        inputMode="decimal"
        autoComplete="off"
        placeholder=" "
        defaultValue={start}
        aria-invalid={invalid}
        aria-describedby={describedBy}
      />
      <label htmlFor={id}>{label}</label>
    </div>
  );
}

/** A ring that empties as the 10 minutes run out; the words say the time. */
function Expiry({ at }: { at: string }) {
  const end = Date.parse(at);
  const [left, setLeft] = useState<number | null>(null);
  useEffect(() => {
    const tick = () => setLeft(Math.max(0, end - Date.now()));
    tick();
    const t = window.setInterval(tick, 1000);
    return () => window.clearInterval(t);
  }, [end]);
  if (left === null) return null;
  const mins = Math.ceil(left / 60_000);
  const share = Math.min(1, left / 600_000);
  return (
    <p className="consent-expiry" data-late={left < 60_000}>
      <svg viewBox="0 0 20 20" aria-hidden="true">
        <circle cx="10" cy="10" r="8" pathLength={100} />
        <circle
          className="left"
          cx="10"
          cy="10"
          r="8"
          pathLength={100}
          style={{ strokeDashoffset: 100 - share * 100 }}
        />
      </svg>
      {left === 0
        ? "This request has ended. Start again from the app."
        : `This request waits ${mins === 1 ? "1 more minute" : `${mins} more minutes`}.`}
    </p>
  );
}

function WarnIcon() {
  return (
    <svg className="consent-icon" viewBox="0 0 20 20" aria-hidden="true">
      <path d="M10 3l8 14H2z" fill="none" stroke="currentColor" strokeWidth="1.6" />
      <path d="M10 8v4M10 14.5v.5" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
    </svg>
  );
}
