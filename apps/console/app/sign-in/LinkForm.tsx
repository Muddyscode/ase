"use client";

import { useActionState } from "react";
import { Submit } from "../_components/Submit";
import { sendLink, type LinkState } from "./actions";

const START: LinkState = { sent: false, email: "", error: null };

export function LinkForm({ next }: { next: string }) {
  const [state, action] = useActionState(sendLink, START);
  if (state.sent) {
    return (
      <div role="status">
        <h1>Check your email</h1>
        <p className="muted">
          If {state.email} can use the console, a sign-in link is on its way. It works once, on this
          device.
        </p>
      </div>
    );
  }
  return (
    <form action={action} noValidate>
      <h1>Console</h1>
      <p className="muted">Operators only. We will email you a link, then ask for your code.</p>
      <label htmlFor="email">Email</label>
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
      <input type="hidden" name="next" value={next} />
      {state.error !== null && (
        <p id="email-error" className="note error" role="alert">
          {state.error}
        </p>
      )}
      <Submit className="primary wide" pending="Sending">
        Email me a link
      </Submit>
    </form>
  );
}
