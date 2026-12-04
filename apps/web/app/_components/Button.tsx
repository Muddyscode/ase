import type { ReactNode } from "react";
import { ArrowIcon } from "./Icons";

/** A link styled as a button. The hover fill and arrow nudge live in globals.css. */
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
      <span className="button-label">{children}</span>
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
      <span className="button-label">{children}</span>
      {arrow && <ArrowIcon className="button-arrow" />}
    </button>
  );
}
