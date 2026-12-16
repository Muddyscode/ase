import type { ReactNode } from "react";
import { ArrowIcon } from "./Icons";

/**
 * The label twice: on hover the first slides up and the copy slides in from
 * below (globals.css). Screen readers hear it once.
 */
function Label({ children }: { children: ReactNode }) {
  return (
    <span className="button-label">
      <span>{children}</span>
      <span aria-hidden="true">{children}</span>
    </span>
  );
}

/** A link styled as a button. The hover fill, glow and arrow nudge live in globals.css. */
export function Button({
  href,
  children,
  variant = "primary",
  external = false,
}: {
  href: string;
  children: ReactNode;
  variant?: "primary" | "secondary";
  external?: boolean;
}) {
  return (
    <a
      className={`button button--${variant}`}
      href={href}
      {...(external ? { target: "_blank", rel: "noopener noreferrer" } : {})}
    >
      <Label>{children}</Label>
      <ArrowIcon className="button-arrow" />
    </a>
  );
}

/** A real <button> with the same look, for actions on the page. */
export function ActionButton({
  children,
  onClick,
  variant = "primary",
  arrow = true,
}: {
  children: ReactNode;
  onClick: () => void;
  variant?: "primary" | "secondary";
  arrow?: boolean;
}) {
  return (
    <button type="button" className={`button button--${variant}`} onClick={onClick}>
      <Label>{children}</Label>
      {arrow && <ArrowIcon className="button-arrow" />}
    </button>
  );
}
