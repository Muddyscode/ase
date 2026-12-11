"use client";

import { useActionState } from "react";
import { sendMagicLink, type SignInState } from "./actions";

const START: SignInState = { sent: false, email: "", error: null };

export function SignInForm({ next }: { next: string }) {
  const [state, action, pending] = useActionState(sendMagicLink, START);

  if (state.sent) {
    return (
      <p className="signin-sent" role="status">
        If {state.email} has an Àṣẹ account, a sign-in link is on its way. Open it on this device.
      </p>
    );
  }

  return (
    <form action={action} className="signin-form">
      <input type="hidden" name="next" value={next} />
      <label htmlFor="email">Work email</label>
      <input
        id="email"
        name="email"
        type="email"
        autoComplete="email"
        required
        defaultValue={state.email}
        aria-invalid={state.error !== null}
        aria-describedby={state.error === null ? undefined : "email-error"}
      />
      {state.error !== null && (
        <p id="email-error" className="form-error" role="alert">
          {state.error}
        </p>
      )}
      <button type="submit" className="button button--primary" disabled={pending}>
        <span className="button-label">{pending ? "Sending" : "Email me a sign-in link"}</span>
      </button>
    </form>
  );
}
