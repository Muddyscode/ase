import { BankIcon, MoonIcon, PeopleIcon } from "../../_components/Icons";

/**
 * Rule 11 drawn as three rungs. The first rung's amount belongs to each
 * agent's rule set, not the ladder (rule 12), so it is named, not priced.
 */
export function Ladder({ singleApproverMax }: { singleApproverMax: string }) {
  const rungs = [
    {
      key: "agent",
      amount: "Up to the agent's own limit",
      who: "The agent pays on its own",
      detail: "Only to a payee it has paid before, inside its rule set.",
    },
    {
      key: "one",
      amount: `Above that, up to ${singleApproverMax}`,
      who: "One approver says yes",
      detail: "Someone whose approval limit covers the amount.",
    },
    {
      key: "two",
      amount: `Above ${singleApproverMax}`,
      who: "The owner, then a second person",
      detail: "The owner approves first; another approver confirms.",
    },
  ] as const;
  return (
    <ol className="rl-ladder">
      {rungs.map((r, i) => (
        <li key={r.key} className={`rl-rung rl-rung--${r.key}`} style={{ "--i": i } as never}>
          <span className="rl-step" aria-hidden="true">
            {i + 1}
          </span>
          <span className="rl-rung-words">
            <span className="rl-amount mono">{r.amount}</span>
            <strong>{r.who}</strong>
            <span className="muted">{r.detail}</span>
          </span>
        </li>
      ))}
    </ol>
  );
}

/** Rule 13: what always waits for a person. */
export function AlwaysAPerson({
  nightStarts,
  nightEnds,
  timezone,
  hold,
}: {
  nightStarts: string;
  nightEnds: string;
  timezone: string;
  hold: string;
}) {
  return (
    <ul className="rl-always">
      <li>
        <span className="mg-avatar">
          <PeopleIcon />
        </span>
        <span>
          <strong>The first payment to a new payee.</strong>
          <span className="muted"> A new payee also waits before an agent can pay it.</span>
        </span>
      </li>
      <li>
        <span className="mg-avatar">
          <MoonIcon />
        </span>
        <span>
          <strong>
            Payments between <span className="mono">{nightStarts}</span> and{" "}
            <span className="mono">{nightEnds}</span>, {timezone} time.
          </strong>
          <span className="muted"> Only for agents whose rule set asks for a person at night.</span>
        </span>
      </li>
      <li>
        <span className="mg-avatar">
          <BankIcon />
        </span>
        <span>
          <strong>A payee whose bank details changed in the last {hold}.</strong>
          <span className="muted"> The old details stay blocked for that time too.</span>
        </span>
      </li>
    </ul>
  );
}
