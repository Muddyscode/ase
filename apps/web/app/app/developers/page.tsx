import Link from "next/link";
import { accountApi, memberApi } from "../../_lib/member-api";
import { readConfig } from "../../_lib/settings";
import { Problem } from "../_components/Problem";
import { KeyMaker } from "./KeyMaker";
import "./developers.css";

export const metadata = { title: "Developers · àṣẹ", robots: { index: false, follow: false } };

function day(iso: string): string {
  return new Date(iso).toLocaleDateString("en-GB", {
    day: "numeric",
    month: "short",
    year: "numeric",
  });
}

/** Agent keys: make one, see which are in use. Owners only make keys. */
export default async function DevelopersPage() {
  const [account, agents] = await Promise.all([accountApi.get(), memberApi.agents()]);
  if (!agents.ok) return <Problem result={agents} />;
  const owner = account.ok && account.value.membership?.role === "owner";
  const apiUrl = readConfig()?.apiUrl ?? "https://ase-api.vercel.app";
  const items = agents.value.items;

  return (
    <>
      <h1 className="dash-title">Your agent keys</h1>
      <p className="muted dev-lede">
        An agent uses its key to ask Àṣẹ to spend. A key is shown once, when you make it. Making a
        new one stops the old one at once. Setup for Claude Desktop, Claude Code and plain REST is
        in the <Link href="/docs">docs</Link>.
      </p>

      {items.length === 0 ? (
        <div className="empty">
          <p>This workspace has no agents yet.</p>
        </div>
      ) : (
        <ul className="dev-agents">
          {items.map((a) => (
            <li key={a.id} className="dev-agent">
              <div className="dev-agent-head">
                <p className="dev-agent-name">{a.name}</p>
                <p className="muted dev-agent-meta">
                  <span className="mono">{a.keyPrefix}…</span> · made {day(a.keyCreatedAt)}
                  {a.status === "paused" ? " · paused" : ""}
                </p>
              </div>
              {owner ? (
                <KeyMaker agentId={a.id} agentName={a.name} apiUrl={apiUrl} />
              ) : (
                <p className="muted dev-agent-meta">Only the workspace owner can make keys.</p>
              )}
            </li>
          ))}
        </ul>
      )}
    </>
  );
}
