import Link from "next/link";
import { redirect } from "next/navigation";
import { AgentIcon, ArrowIcon } from "../../_components/Icons";
import { currentWorkspace, workspaceApi, type MandateItem } from "../../_lib/member-api";
import { formatAmount, formatWhen } from "../../_lib/wire";
import { Problem } from "../_components/Problem";
import { holdWords, PERIOD_WORDS } from "./amounts";
import { Ladder, AlwaysAPerson } from "./Ladder";
import { LadderForm } from "./LadderForm";
import "../_components/manage.css";
import "./rules.css";

export const metadata = { title: "Rules · àṣẹ" };

/**
 * Screen 50, with screen 25 under it: who has to say yes, and when
 * (ADR 0016, rules 11 to 13), then what each agent may spend. Everyone sees
 * the ladder; developers don't see the agents' rule sets; only owners change
 * either. The API checks every one of those again.
 */
export default async function RulesPage() {
  const current = await currentWorkspace();
  if (current === null) redirect("/app");
  const { workspace, role } = current;
  const isOwner = role === "owner";
  const seesMandates = role !== "developer";

  const [ladder, mandates] = await Promise.all([
    workspaceApi.ladder(workspace.id),
    seesMandates ? workspaceApi.mandates(workspace.id) : Promise.resolve(null),
  ]);
  if (!ladder.ok) return <Problem result={ladder} />;
  const l = ladder.value;

  return (
    <div className="mg">
      <header className="mg-head">
        <h1 className="dash-title">Who says yes, and when.</h1>
        <p className="lede muted">
          {isOwner
            ? "Bigger payments need more people. Change the amounts here; every change is kept as a new version."
            : "Bigger payments need more people. Only owners change these rules."}
        </p>
      </header>

      <section className="mg-section" aria-labelledby="ladder">
        <h2 id="ladder" className="mg-panel-title">
          The ladder
        </h2>
        <Ladder singleApproverMax={formatAmount(l.singleApproverMax)} />
        <p className="mg-hint muted rl-version">
          {`Version ${l.version}, set ${formatWhen(l.createdAt)}.`}
        </p>
      </section>

      <section className="mg-section" aria-labelledby="always">
        <h2 id="always" className="mg-panel-title">
          Always a person, whatever the amount
        </h2>
        <AlwaysAPerson
          nightStarts={l.nightStarts}
          nightEnds={l.nightEnds}
          timezone={l.timezone}
          hold={holdWords(l.bankChangeHoldHours)}
        />
      </section>

      {isOwner && (
        <section className="mg-panel" aria-labelledby="change-ladder">
          <h2 id="change-ladder" className="mg-panel-title">
            Change the ladder
          </h2>
          <LadderForm
            singleApproverMax={l.singleApproverMax.minor}
            timezone={l.timezone}
            bankChangeHoldHours={l.bankChangeHoldHours}
          />
        </section>
      )}

      {mandates !== null && (
        <section className="mg-section" aria-labelledby="agents">
          <h2 id="agents" className="mg-panel-title">
            What each agent may spend
          </h2>
          {mandates.ok ? (
            <RuleSets items={mandates.value.items} />
          ) : (
            <p className="form-error" role="alert">
              {mandates.message}
            </p>
          )}
        </section>
      )}
    </div>
  );
}

function RuleSets({ items }: { items: readonly MandateItem[] }) {
  if (items.length === 0) {
    return (
      <div className="mg-empty">
        <span className="mg-empty-icon">
          <AgentIcon />
        </span>
        <p>No agent has spending rules yet.</p>
        <p className="muted">An agent gets its first rules when it is set up.</p>
      </div>
    );
  }
  return (
    <ul className="mg-list" aria-label="Agents' rule sets">
      {items.map((item) => {
        const m = item.current;
        const threshold =
          m.approvalThreshold.minor === "0"
            ? "asks about every payment"
            : `asks above ${formatAmount(m.approvalThreshold)}`;
        return (
          <li key={m.id}>
            <Link href={`/app/rules/${m.id}`} className="mg-card mg-card--row rl-set">
              <span className="mg-avatar">
                <AgentIcon />
              </span>
              <span className="mg-card-words">
                <span className="mg-card-title">
                  {item.agentName}
                  <span className="mg-chip">
                    {m.budget.currency === "NGN" ? "Naira" : "Dollars"}
                  </span>
                  {!m.allowNight && <span className="mg-chip mg-chip--wait">Asks at night</span>}
                </span>
                <p className="muted">{m.purpose}</p>
                <p className="mono rl-numbers">
                  {formatAmount(m.budget)} {PERIOD_WORDS[m.period].each} · up to{" "}
                  {formatAmount(m.singleCap)} a payment · {threshold}
                </p>
              </span>
              <ArrowIcon className="rl-go" />
            </Link>
          </li>
        );
      })}
    </ul>
  );
}
