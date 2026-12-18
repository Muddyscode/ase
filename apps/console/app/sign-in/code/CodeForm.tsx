"use client";

import { useActionState } from "react";
import { Submit } from "../../_components/Submit";
import { setUp, verify, type CodeState, type SetupState } from "./actions";

function CodeFields({ factorId, next }: { factorId: string; next: string }) {
  const [state, action] = useActionState(verify, { error: null } satisfies CodeState);
  return (
    <form action={action} noValidate>
      <label htmlFor="code">Six-digit code</label>
      <input
        id="code"
        name="code"
        className="code"
        inputMode="numeric"
        autoComplete="one-time-code"
        pattern="[0-9 ]*"
        maxLength={7}
        autoFocus
        required
        aria-invalid={state.error !== null}
        aria-describedby={state.error === null ? undefined : "code-error"}
      />
      <input type="hidden" name="factorId" value={factorId} />
      <input type="hidden" name="next" value={next} />
      {state.error !== null && (
        <p id="code-error" className="note error" role="alert">
          {state.error}
        </p>
      )}
      <Submit className="primary wide" pending="Checking">
        Open the console
      </Submit>
    </form>
  );
}

/** An operator who already has an authenticator: just the code. */
export function CodeForm({ factorId, next }: { factorId: string; next: string }) {
  return (
    <>
      <h1>Your code</h1>
      <p className="muted">Open your authenticator app and enter the code for Àṣẹ console.</p>
      <CodeFields factorId={factorId} next={next} />
    </>
  );
}

/** First time: add the console to an authenticator app, then enter its code. */
export function SetupForm({ next }: { next: string }) {
  const [state, action] = useActionState(setUp, { kind: "idle", error: null } as SetupState);
  if (state.kind === "scan") {
    return (
      <>
        <h1>Scan this code</h1>
        <p className="muted">
          Use an authenticator app such as 1Password, Google Authenticator or Authy, then enter the
          six digits it shows.
        </p>
        {/* A data: URL from Supabase, checked in the action; next/image adds nothing here. */}
        <img className="qr" src={state.qr} alt="QR code for your authenticator app" />
        <p className="muted secret mono">Or type this key: {state.secret}</p>
        <CodeFields factorId={state.factorId} next={next} />
      </>
    );
  }
  return (
    <form action={action}>
      <h1>Add an authenticator</h1>
      <p className="muted">
        The console asks for a six-digit code from an authenticator app every time you sign in. You
        set it up once.
      </p>
      {state.error !== null && (
        <p className="note error" role="alert">
          {state.error}
        </p>
      )}
      <Submit className="primary wide" pending="Preparing">
        Set it up
      </Submit>
    </form>
  );
}
