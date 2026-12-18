import Link from "next/link";
import type { ReactNode } from "react";
import { ArrowIcon } from "../../_components/Icons";
import { shares, type Stage } from "./format";

/** Status is never colour alone: a mark and a word go together. */
export function StageMark({ stage }: { stage: Stage }) {
  return (
    <svg
      className={`hm-mark hm-mark--${stage}`}
      width="16"
      height="16"
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.75"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
    >
      <circle cx="8" cy="8" r="6.5" strokeWidth="1.25" />
      {stage === "paid" && <path className="hm-mark-tick" d="M5.2 8.2l1.9 1.9 3.7-3.9" />}
      {stage === "waiting" && <path d="M8 4.8V8l2.1 1.4" />}
      {stage === "moving" && <path d="M5 8h5.2M8.6 6l2 2-2 2" />}
      {stage === "attention" && <path d="M8 4.8v3.6M8 10.9v.1" />}
      {stage === "stopped" && <path d="M5 8h6" />}
    </svg>
  );
}

const STAGE_WORDS: Record<Stage, string> = {
  paid: "Paid",
  waiting: "Waiting for an answer",
  moving: "On its way",
  attention: "Needs someone to look",
  stopped: "Stopped",
};

export function stageWords(stage: Stage): string {
  return STAGE_WORDS[stage];
}

/**
 * Where things stand, as one bar: waiting, on its way, needs a look. The
 * segments grow in from the left once, 40ms apart; reduced motion shows them
 * as they are.
 */
export function StageBar({
  parts,
}: {
  parts: readonly { stage: Stage; count: number; label: string }[];
}) {
  const pct = shares(parts.map((p) => p.count));
  const any = parts.some((p) => p.count > 0);
  let x = 0;
  return (
    <figure className="hm-bar">
      <svg
        className="hm-bar-track"
        viewBox="0 0 100 8"
        preserveAspectRatio="none"
        role="img"
        aria-label={
          any
            ? parts.map((p) => `${p.count} ${p.label.toLowerCase()}`).join(", ")
            : "Nothing in play"
        }
      >
        <rect className="hm-bar-empty" x="0" y="0" width="100" height="8" rx="4" />
        {parts.map((p, i) => {
          const w = pct[i] ?? 0;
          const at = x;
          x += w;
          if (w === 0) return null;
          return (
            <rect
              key={p.stage}
              className={`hm-bar-part hm-bar-part--${p.stage}`}
              style={{ animationDelay: `${i * 40}ms` }}
              x={at}
              y="0"
              width={w}
              height="8"
            />
          );
        })}
      </svg>
      <figcaption className="hm-bar-key">
        {parts.map((p) => (
          <span key={p.stage} className="hm-bar-key-item">
            <StageMark stage={p.stage} />
            <span className="mono">{p.count}</span> {p.label}
          </span>
        ))}
      </figcaption>
    </figure>
  );
}

export function Section({
  title,
  more,
  children,
  index = 0,
}: {
  title: string;
  more?: { href: string; label: string };
  children: ReactNode;
  /** Its place on the page, for the 40ms stagger as it rises in. */
  index?: number;
}) {
  return (
    <section className="hm-section" style={{ animationDelay: `${120 + index * 40}ms` }}>
      <header className="hm-section-head">
        <h2>{title}</h2>
        {more !== undefined && (
          <Link href={more.href} className="hm-more">
            {more.label}
            <ArrowIcon className="hm-more-arrow" />
          </Link>
        )}
      </header>
      {children}
    </section>
  );
}

/** One line in a list: what, a word on where it is, and the money on the right. */
export function Row({
  href,
  stage,
  title,
  detail,
  amount,
  sub,
}: {
  href?: string;
  stage: Stage;
  title: string;
  detail: string;
  amount?: string;
  sub?: string;
}) {
  const body = (
    <>
      <StageMark stage={stage} />
      <span className="hm-row-text">
        <span className="hm-row-title">{title}</span>
        <span className="hm-row-detail">{detail}</span>
      </span>
      {amount !== undefined && (
        <span className="hm-row-money">
          <span className="mono">{amount}</span>
          {sub !== undefined && <span className="hm-row-sub">{sub}</span>}
        </span>
      )}
    </>
  );
  return (
    <li>
      {href === undefined ? (
        <div className="hm-row">{body}</div>
      ) : (
        <Link href={href} className="hm-row hm-row--link">
          {body}
        </Link>
      )}
    </li>
  );
}

export function Quiet({ children }: { children: ReactNode }) {
  return <p className="hm-quiet">{children}</p>;
}
