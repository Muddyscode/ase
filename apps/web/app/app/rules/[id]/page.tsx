import Link from "next/link";
import { redirect } from "next/navigation";
import { AgentIcon } from "../../../_components/Icons";
import { currentWorkspace, workspaceApi, type MandateVersion } from "../../../_lib/member-api";
import { formatAmount, formatWhen } from "../../../_lib/wire";
import { Problem } from "../../_components/Problem";
import { PERIOD_WORDS } from "../amounts";
import { MandateForm } from "../MandateForm";
import "../../_components/manage.css";
import "../rules.css";

export const metadata = { title: "Agent rules · àṣẹ" };

const sentence = (t: string) => (/[.!?]$/.test(t) ? t : `${t}.`);

const asks = (m: MandateVersion) =>
  m.approvalThreshold.minor === "0"
    ? "Every payment"
    : `Above ${formatAmount(m.approvalThreshold)}`;

/**
 * Screen 26: one agent's rule set in one currency, its versions, and for an
 * owner, a form that saves a new version. Any version's id opens the set.
 */
export default async function RuleSetPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const current = await currentWorkspace();
  if (current === null) redirect("/app");
  if (current.role === "developer") redirect("/app/rules");
  const r = await workspaceApi.mandates(current.workspace.id);
  if (!r.ok) return <Problem result={r} />;
  const item = r.value.items.find((i) => i.versions.some((v) => v.id === id));
  if (item === undefined) {
    return (
      <div className="empty">
        <p>No rule set with that id in your workspace.</p>
        <Link href="/app/rules">Back to the rules</Link>
      </div>
    );
  }
  const m = item.current;
  const isOwner = current.role === "owner";
  const currencyName = m.budget.currency === "NGN" ? "naira" : "dollars";
  const nowMs = Date.now();
  const startsLater = Date.parse(m.activeFrom) > nowMs;

  return (
    <div className="mg">
      <p className="rl-back">
        <Link href="/app/rules">Rules</Link>
      </p>
      <header className="mg-head rl-head">
        <span className="mg-avatar rl-head-icon">
          <AgentIcon />
        </span>
        <div>
          <h1 className="dash-title">{item.agentName}</h1>
          <p className="lede muted">
            {`${sentence(m.purpose)} These are its rules in ${currencyName}, version ${m.version}${
              startsLater ? `, starting ${formatWhen(m.activeFrom)}` : ""
            }.`}
          </p>
        </div>
      </header>

      <dl className="rl-figures">
        <div>
          <dt>{PERIOD_WORDS[m.period].noun}&apos;s budget</dt>
          <dd className="mono">{formatAmount(m.budget)}</dd>
        </div>
        <div>
          <dt>One payment, at most</dt>
          <dd className="mono">{formatAmount(m.singleCap)}</dd>
        </div>
        <div>
          <dt>A person approves</dt>
          <dd className="mono">{asks(m)}</dd>
        </div>
        <div>
          <dt>Requests an hour</dt>
          <dd className="mono">{m.maxRequestsPerHour.toLocaleString("en-NG")}</dd>
        </div>
        <div>
          <dt>At night</dt>
          <dd>{m.allowNight ? "May pay alone" : "Asks a person"}</dd>
        </div>
      </dl>
      <p className="mg-hint muted">
        These can be stricter than the ladder, never looser. The ladder still decides who approves.
      </p>

      {isOwner ? (
        <section className="mg-panel" aria-labelledby="change-rules">
          <h2 id="change-rules" className="mg-panel-title">
            Change these rules
          </h2>
          <MandateForm current={m} />
        </section>
      ) : (
        <p className="muted">Only owners change an agent&apos;s rules.</p>
      )}

      <section className="mg-section" aria-labelledby="versions">
        <h2 id="versions" className="mg-panel-title">
          {item.versions.length === 1 ? "One version so far" : `${item.versions.length} versions`}
        </h2>
        <ol className="rl-versions">
          {item.versions.map((v) => (
            <li key={v.id} className={v.id === m.id ? "is-current" : undefined}>
              <span className="rl-dot" aria-hidden="true" />
              <span>
                <strong>Version {v.version}</strong>
                <span className="muted"> · from {formatWhen(v.activeFrom)}</span>
                <span className="mono rl-numbers">
                  {formatAmount(v.budget)} {PERIOD_WORDS[v.period].each} · up to{" "}
                  {formatAmount(v.singleCap)} · asks {asks(v).toLowerCase()}
                  {v.allowNight ? " · pays at night" : ""}
                </span>
              </span>
            </li>
          ))}
        </ol>
      </section>
    </div>
  );
}
