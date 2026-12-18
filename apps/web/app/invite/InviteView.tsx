"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useState, useTransition } from "react";
import { Wordmark } from "../_components/Wordmark";
import { SealPanel } from "../sign-in/SealPanel";
import { acceptInvitation } from "./actions";
import { TOKEN_KEY, keep, kept, tokenFromHash } from "./token";

/**
 *   reading    looking for the invitation (first paint)
 *   none       no invitation in the link or this browser
 *   sign_in    an invitation, and nobody signed in
 *   ready      an invitation, and someone signed in
 *   invalid    the API refused it; the kept copy is forgotten
 *   joined     accepted; on the way to the dashboard
 */
type Stage = "reading" | "none" | "sign_in" | "ready" | "invalid" | "joined";

const SEAL: Record<Stage, "idle" | "focus" | "pending" | "error" | "sent"> = {
  reading: "idle",
  none: "error",
  sign_in: "idle",
  ready: "focus",
  invalid: "error",
  joined: "sent",
};

const CAPTION: Record<Stage, string> = {
  reading: "Opening your invitation.",
  none: "No invitation here.",
  sign_in: "Sign in to accept.",
  ready: "One tap to join.",
  invalid: "Not this one.",
  joined: "You're in.",
};

function forget(): void {
  try {
    window.localStorage.removeItem(TOKEN_KEY);
  } catch {
    // Storage blocked: nothing was kept.
  }
}

export function InviteView({ email }: { email: string | null }) {
  const router = useRouter();
  const [token, setToken] = useState<string | null>(null);
  const [stage, setStage] = useState<Stage>("reading");
  const [message, setMessage] = useState<string | null>(null);
  const [pending, start] = useTransition();

  useEffect(() => {
    const now = Date.now();
    const fromLink = tokenFromHash(window.location.hash);
    let found = fromLink;
    try {
      if (fromLink !== null) window.localStorage.setItem(TOKEN_KEY, keep(fromLink, now));
      else found = kept(window.localStorage.getItem(TOKEN_KEY), now);
      if (found === null) window.localStorage.removeItem(TOKEN_KEY);
    } catch {
      // Storage blocked: the token in the link still works in this tab.
    }
    // Take the token out of the address bar and history.
    if (window.location.hash !== "") {
      window.history.replaceState(null, "", window.location.pathname);
    }
    setToken(found);
    setStage(found === null ? "none" : email === null ? "sign_in" : "ready");
  }, [email]);

  function accept(): void {
    if (token === null) return;
    setMessage(null);
    start(async () => {
      const r = await acceptInvitation(token);
      switch (r.kind) {
        case "joined":
          forget();
          setStage("joined");
          router.replace("/app");
          router.refresh();
          return;
        case "signed_out":
          setStage("sign_in");
          return;
        case "invalid":
          forget();
          setMessage(r.message);
          setStage("invalid");
          return;
        case "failed":
          setMessage(r.message);
          return;
      }
    });
  }

  const seal = pending ? "pending" : SEAL[stage];

  return (
    <main className="signin" data-stage={seal}>
      <section className="signin-panel" aria-labelledby="invite-title">
        <Link href="/" className="signin-home" aria-label="àṣẹ home">
          <Wordmark />
        </Link>

        <div className="signin-body" aria-live="polite">
          {stage === "reading" && (
            <>
              <h1 id="invite-title">Your invitation</h1>
              <p className="signin-lede">Opening it now.</p>
            </>
          )}

          {stage === "none" && (
            <>
              <h1 id="invite-title">No invitation here</h1>
              <p className="signin-lede">
                Open the invitation link you were sent, in full. If it has been more than 7 days,
                ask the owner to invite you again.
              </p>
            </>
          )}

          {stage === "sign_in" && (
            <>
              <h1 id="invite-title">You&apos;re invited to a workspace</h1>
              <p className="signin-lede">
                Sign in with the email address the invitation was sent to. Open the sign-in link in
                this browser and you&apos;ll come straight back here.
              </p>
              <Link href="/sign-in?next=/invite" className="signin-submit">
                <span>Sign in to accept</span>
                <svg className="signin-submit-seal" viewBox="0 0 100 100" aria-hidden="true">
                  <circle className="ring" cx="50" cy="50" r="38" pathLength={100} />
                  <circle className="dot" cx="50" cy="50" r="9" />
                </svg>
              </Link>
            </>
          )}

          {stage === "ready" && (
            <>
              <h1 id="invite-title">You&apos;re invited to a workspace</h1>
              <p className="signin-lede">
                You&apos;re signed in as <span className="signin-address">{email}</span>. The
                invitation works only for the address it was sent to.
              </p>
              {message !== null && (
                <p className="signin-error" role="alert">
                  {message}
                </p>
              )}
              <button type="button" className="signin-submit" onClick={accept} disabled={pending}>
                <span>{pending ? "Joining" : "Accept invitation"}</span>
                <svg className="signin-submit-seal" viewBox="0 0 100 100" aria-hidden="true">
                  <circle className="ring" cx="50" cy="50" r="38" pathLength={100} />
                  <circle className="dot" cx="50" cy="50" r="9" />
                </svg>
              </button>
              <form action="/auth/sign-out" method="post" className="signin-again">
                <button type="submit" className="signin-link">
                  Not you? Sign out
                </button>
              </form>
            </>
          )}

          {stage === "invalid" && (
            <>
              <h1 id="invite-title">This invitation can&apos;t be used</h1>
              <p className="signin-lede">{message}</p>
              <p className="signin-lede">
                It may have been used, revoked or sent to a different email address.
              </p>
            </>
          )}

          {stage === "joined" && (
            <div role="status">
              <h1 id="invite-title">You&apos;re in</h1>
              <p className="signin-lede">Taking you to the workspace.</p>
            </div>
          )}
        </div>
      </section>

      <SealPanel caption={pending ? "Joining." : CAPTION[stage]} />
    </main>
  );
}
