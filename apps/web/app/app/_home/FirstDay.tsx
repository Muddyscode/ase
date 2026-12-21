import Link from "next/link";
import { ArrowIcon } from "../../_components/Icons";
import { developerApi, workspaceApi, type ApiResult } from "../../_lib/member-api";
import type { HomeProps } from "./Home";
import { firstDaySteps, nextStep, progress, type FirstDayStep } from "./first-day";

const count = <T,>(r: ApiResult<{ items: readonly T[] }>, keep: (t: T) => boolean = () => true) =>
  r.ok ? r.value.items.filter(keep).length : null;

/**
 * Screen 63: the home before anything has been paid. It lists what has to be
 * true for the agent's first request to go through, ticks what already is,
 * and points at the next one. The usual home takes over at the first payment.
 */
export async function FirstDay({ workspace, role }: Omit<HomeProps, "nowMs">) {
  const owner = role === "owner";
  const id = workspace.id;
  const skip = Promise.resolve(null);
  const [keys, payees, mandates, members, invitations] = await Promise.all([
    owner ? developerApi.keys(id) : skip,
    owner || role === "payer" ? workspaceApi.payees(id) : skip,
    owner ? workspaceApi.mandates(id) : skip,
    owner ? workspaceApi.members(id) : skip,
    owner ? workspaceApi.invitations(id) : skip,
  ]);

  const steps = firstDaySteps({
    role,
    audience: workspace.audience,
    liveKeys: keys === null ? null : count(keys, (k) => k.revokedAt === null),
    payees: payees === null ? null : count(payees),
    savedLimits: mandates === null ? null : count(mandates, (m) => m.versions.length > 1),
    members: members === null ? null : count(members),
    invitations: invitations === null ? null : count(invitations),
  });
  const { done, of } = progress(steps);
  const next = nextStep(steps);
  const ready = of > 0 && done === of;

  return (
    <div className="hm fd">
      <header className="hm-hero fd-hero">
        <div className="fd-hero-text">
          <p className="hm-eyebrow">{workspace.name} · first day</p>
          <h1 className="hm-title">
            {steps.length === 0
              ? "Nothing has been paid yet."
              : ready
                ? "Ready for the first payment."
                : "A few things before the first payment."}
          </h1>
          <p className="hm-lede">
            {steps.length === 0
              ? "When the agent asks to pay, it shows here, and anything that needs your answer comes to you as a notice."
              : ready
                ? "Everything the agent needs is in place. Ask it to pay a bill and it lands here, inside your limits."
                : "Each step ticks itself once it is done, so come back to this page as you go."}
          </p>
        </div>
        {of > 0 && <Ring done={done} of={of} />}
      </header>

      {steps.length > 0 && (
        <ol className="fd-steps" aria-label="Before the first payment">
          {steps.map((s, i) => (
            <Step key={s.id} step={s} index={i} next={next?.id === s.id} />
          ))}
        </ol>
      )}

      <section className="hm-section fd-then" style={{ animationDelay: "280ms" }}>
        <header className="hm-section-head">
          <h2>Then ask your agent to pay</h2>
        </header>
        <p className="hm-lede">
          It sends a payment request with its key. Inside your limits it goes straight through;
          above your line it waits for a person. In the sandbox the money is fake.
        </p>
        <Link href="/docs" className="hm-more">
          How an agent asks to pay
          <ArrowIcon className="hm-more-arrow" />
        </Link>
      </section>
    </div>
  );
}

function Step({ step, index, next }: { step: FirstDayStep; index: number; next: boolean }) {
  const state = step.done ? "done" : next ? "next" : "open";
  return (
    <li
      className={`fd-step fd-step--${state}`}
      style={{ animationDelay: `${120 + index * 40}ms` }}
      aria-current={next ? "step" : undefined}
    >
      <StepMark done={step.done} number={index + 1} />
      <div className="fd-step-body">
        <h2 className="fd-step-title">
          {step.title}
          {step.optional && <span className="fd-optional">Optional</span>}
        </h2>
        <p className="fd-step-detail">{step.detail}</p>
      </div>
      <p className="fd-step-state">{step.done ? "Done" : next ? "Next" : "Not yet"}</p>
      <Link
        href={step.href}
        className={next ? "button button--primary fd-step-link" : "hm-more fd-step-link"}
      >
        {next ? (
          <span className="button-label">
            <span>{step.action}</span>
            <span aria-hidden="true">{step.action}</span>
          </span>
        ) : (
          <>
            {step.done ? step.doneAction : step.action}
            <ArrowIcon className="hm-more-arrow" />
          </>
        )}
      </Link>
    </li>
  );
}

/** A number while open; the tick draws itself once the step is done. */
function StepMark({ done, number }: { done: boolean; number: number }) {
  return (
    <svg className="fd-mark" viewBox="0 0 32 32" aria-hidden="true" focusable="false">
      <circle className="fd-mark-ring" cx="16" cy="16" r="14" pathLength={100} />
      {done ? (
        <path className="fd-mark-tick" d="M10 16.5l4 4 8-9" pathLength={100} />
      ) : (
        <text className="fd-mark-num" x="16" y="16" textAnchor="middle" dominantBaseline="central">
          {number}
        </text>
      )}
    </svg>
  );
}

/** How far along, drawn as a ring that fills to its share once. */
function Ring({ done, of }: { done: number; of: number }) {
  const share = Math.round((done / of) * 100);
  return (
    <svg
      className="fd-ring"
      viewBox="0 0 120 120"
      role="img"
      aria-label={`${done} of ${of} steps done`}
    >
      <circle className="fd-ring-track" cx="60" cy="60" r="50" pathLength={100} />
      <circle
        className="fd-ring-fill"
        cx="60"
        cy="60"
        r="50"
        pathLength={100}
        style={{ strokeDasharray: `${share} 100` }}
      />
      <text className="fd-ring-num mono" x="60" y="56" textAnchor="middle">
        {done}/{of}
      </text>
      <text className="fd-ring-words" x="60" y="78" textAnchor="middle">
        done
      </text>
    </svg>
  );
}
