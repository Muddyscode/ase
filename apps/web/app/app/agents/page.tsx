import Link from "next/link";
import { redirect } from "next/navigation";
import { AgentIcon, ArrowIcon } from "../../_components/Icons";
import { currentWorkspace, workspaceApi, type MandateItem } from "../../_lib/member-api";
import { formatAmount, formatWhen } from "../../_lib/wire";
import { Problem } from "../_components/Problem";
import { PERIOD_WORDS } from "../rules/amounts";
import { Disconnect } from "./Disconnect";
import "../_components/manage.css";
import "./agents.css";

export const metadata = { title: "Agents · àṣẹ" };

/**
 * Screen 27: the agents that can ask àṣẹ to pay, what each may use, and when
 * each last asked. Everyone but developers reads it (they see agents through
 * their keys); only owners disconnect one, which stops every key it holds.
 * The payments desk isn't an agent here: it holds no keys.
 */
export default async function AgentsPage() {
  const current = await currentWorkspace();
  if (current === null) redirect("/app");
  const { role, workspace } = current;

  if (role === "developer") {
    return (
      <div className="mg">
        <h1 className="dash-title">Agents</h1>
        <div className="mg-empty">
          <AgentIcon className="mg-empty-icon" />
          <p>Developers see agents through their keys.</p>
          <p>
            <Link href="/app/developers">Open your keys</Link>
          </p>
        </div>
      </div>
    );
  }

  const [agents, mandates] = await Promise.all([
    workspaceApi.connectedAgents(workspace.id),
    workspaceApi.mandates(workspace.id),
  ]);
  if (!agents.ok) return <Problem result={agents} />;
  if (!mandates.ok) return <Problem result={mandates} />;
  const items = agents.value.items;
  const isOwner = role === "owner";
  const connected = items.filter((a) => a.status === "active" && a.activeKeys > 0).length;

  return (
    <div className="mg">
      <header className="mg-head">
        <h1 className="dash-title">
          {items.length === 0
            ? "No agents yet."
            : connected === items.length
              ? `${items.length} ${items.length === 1 ? "agent" : "agents"} connected.`
              : `${connected} of ${items.length} agents connected.`}
        </h1>
        <p className="lede muted">
          The agents that can ask àṣẹ to pay, what each may use, and when each last asked.
          {isOwner && " Disconnecting one stops every key it holds at once."}
        </p>
      </header>

      {items.length === 0 ? (
        <div className="mg-empty">
          <AgentIcon className="mg-empty-icon" />
          <p>No agent can ask àṣẹ to pay yet.</p>
          <p className="muted">An agent connects with a key, which an owner approves.</p>
        </div>
      ) : (
        <ul className="mg-list" aria-label="Agents">
          {items.map((a) => (
            <li key={a.id} className="mg-card ag-card">
              <div className="ag-top">
                <span className="mg-avatar">
                  <AgentIcon />
                </span>
                <div className="mg-card-words">
                  <span className="mg-card-title">
                    {a.name}
                    <Status status={a.status} activeKeys={a.activeKeys} />
                  </span>
                  <p className="muted">
                    {a.lastUsedAt === null
                      ? "No requests in the last 30 days."
                      : `Last asked ${formatWhen(a.lastUsedAt)}.`}{" "}
                    {a.activeKeys === 0
                      ? "No live keys."
                      : `${a.activeKeys} live ${a.activeKeys === 1 ? "key" : "keys"}.`}
                  </p>
                </div>
              </div>
              <Uses sets={mandates.value.items.filter((m) => m.agentId === a.id)} />
              {isOwner && <Disconnect agentId={a.id} name={a.name} connected={a.activeKeys > 0} />}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function Status({ status, activeKeys }: { status: "active" | "paused"; activeKeys: number }) {
  if (status === "paused") {
    return <span className="mg-chip mg-chip--wait">Paused</span>;
  }
  if (activeKeys === 0) {
    return <span className="mg-chip">Disconnected</span>;
  }
  return (
    <span className="mg-chip mg-chip--paid">
      <span className="mg-chip-dot ag-live" aria-hidden="true" />
      Connected
    </span>
  );
}

/** What the agent may use: each of its rule sets, one per currency. */
function Uses({ sets }: { sets: readonly MandateItem[] }) {
  if (sets.length === 0) {
    return <p className="muted ag-uses-none">No spending rules yet, so it can&apos;t pay.</p>;
  }
  return (
    <ul className="ag-uses" aria-label="What it may use">
      {sets.map((item) => {
        const m = item.current;
        const asks =
          m.approvalThreshold.minor === "0"
            ? "a person approves every payment"
            : `a person approves above ${formatAmount(m.approvalThreshold)}`;
        return (
          <li key={m.id}>
            <Link href={`/app/rules/${m.id}`} className="ag-use">
              <span className="ag-use-words">
                <span>{m.purpose}</span>
                <span className="mono muted">
                  {formatAmount(m.budget)} {PERIOD_WORDS[m.period].each} · up to{" "}
                  {formatAmount(m.singleCap)} a payment · {asks}
                  {m.allowNight ? " · pays at night" : ""}
                </span>
              </span>
              <ArrowIcon className="ag-go" />
            </Link>
          </li>
        );
      })}
    </ul>
  );
}
