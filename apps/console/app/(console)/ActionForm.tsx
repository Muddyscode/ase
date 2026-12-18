"use client";

import { useActionState, useEffect, useRef, useState, type ReactNode } from "react";
import { useFormStatus } from "react-dom";

export interface Done {
  readonly error: string | null;
  readonly ok: string | null;
}
export type Act = (prev: Done, form: FormData) => Promise<Done>;

const START: Done = { error: null, ok: null };

/** A form that runs a console action and says how it went, next to the button. */
export function ActionForm({
  action,
  children,
  className,
}: {
  action: Act;
  children: ReactNode;
  className?: string;
}) {
  const [state, run] = useActionState(action, START);
  return (
    <form action={run} className={className}>
      {children}
      {state.error !== null && (
        <p className="note error" role="alert">
          {state.error}
        </p>
      )}
      {state.ok !== null && (
        <p className="note ok" role="status">
          {state.ok}
        </p>
      )}
    </form>
  );
}

/**
 * A button for a step that cannot be undone. The first press only arms
 * it; a second press within four seconds sends the form. No dialog.
 */
export function ArmedButton({
  name,
  value,
  children,
  armed,
}: {
  name: string;
  value: string;
  children: ReactNode;
  armed: ReactNode;
}) {
  const [ready, setReady] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const status = useFormStatus();
  useEffect(
    () => () => {
      if (timer.current !== null) clearTimeout(timer.current);
    },
    [],
  );
  return (
    <button
      type="submit"
      name={name}
      value={value}
      className={ready ? "seal small" : "small"}
      disabled={status.pending}
      aria-live="polite"
      onClick={(e) => {
        if (ready) return;
        e.preventDefault();
        setReady(true);
        timer.current = setTimeout(() => setReady(false), 4000);
      }}
    >
      {ready ? armed : children}
    </button>
  );
}
