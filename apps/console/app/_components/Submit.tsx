"use client";

import type { ReactNode } from "react";
import { useFormStatus } from "react-dom";

/** A submit button that shows the form is on its way and cannot be pressed twice. */
export function Submit({
  children,
  pending,
  className,
  name,
  value,
}: {
  children: ReactNode;
  pending?: ReactNode;
  className?: string;
  name?: string;
  value?: string;
}) {
  const status = useFormStatus();
  return (
    <button
      type="submit"
      className={className}
      disabled={status.pending}
      aria-busy={status.pending}
      {...(name === undefined ? {} : { name })}
      {...(value === undefined ? {} : { value })}
    >
      {status.pending ? (pending ?? children) : children}
    </button>
  );
}
