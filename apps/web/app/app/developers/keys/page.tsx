import Link from "next/link";
import { redirect } from "next/navigation";
import { ArrowIcon, KeyIcon } from "../../../_components/Icons";
import { currentWorkspace, developerApi } from "../../../_lib/member-api";
import { readConfig } from "../../../_lib/settings";
import { formatWhen } from "../../../_lib/wire";
import { Problem } from "../../_components/Problem";
import { DevNav } from "../DevNav";
import { day, managesWebhooks, SCOPE_WORDS, seesKeys } from "../words";
import { AskForm } from "./AskForm";
import { MakeKeyForm } from "./MakeKeyForm";
import "../../_components/manage.css";
import "../developers.css";

export const metadata = { title: "Keys · àṣẹ", robots: { index: false, follow: false } };

const STATUS = {
  waiting: { words: "Waiting for àṣẹ", chip: "mg-chip--wait" },
  approved: { words: "Approved", chip: "mg-chip--paid" },
  rejected: { words: "Not approved", chip: "mg-chip--blocked" },
} as const;

/**
 * Screen 30: the workspace's keys, the approved requests whose key is still
 * to be made, a form to ask for another (rules 39 to 42), and every request
 * so far. Owners and developers only.
 */
export default async function KeysPage() {
  const current = await currentWorkspace();
  if (current === null) redirect("/app");
  const { workspace, role } = current;
  if (!seesKeys(role)) redirect("/app/developers");

  const [keys, requests, agents] = await Promise.all([
    developerApi.keys(workspace.id),
    developerApi.requests(workspace.id),
    developerApi.agents(workspace.id),
  ]);
  if (!keys.ok) return <Problem result={keys} />;
  if (!requests.ok) return <Problem result={requests} />;

  const ready = requests.value.items.filter((r) => r.status === "approved" && r.keyId === null);
  const holders = agents.ok ? agents.value.items.map((a) => ({ id: a.id, name: a.name })) : [];
  const apiUrl = readConfig()?.apiUrl ?? "https://ase-api.vercel.app";
  const items = keys.value.items;

  return (
    <div className="mg">
      <header className="mg-head">
        <h1 className="dash-title">Keys</h1>
        <p className="lede muted">
          A key is shown once, when it is made. Owners can make a new one or stop one at any time.
        </p>
      </header>
      <DevNav active="keys" webhooks={managesWebhooks(role, workspace.mode)} />

      {ready.length > 0 && (
        <section className="mg-section" aria-labelledby="ready-title" id="ready">
          <h2 id="ready-title" className="mg-panel-title">
            Approved, ready to make
          </h2>
          <ul className="mg-list">
            {ready.map((r) => (
              <li key={r.id} className="mg-card is-open">
                <div className="mg-card-words">
                  <p className="mg-card-title">{r.purpose}</p>
                  <p className="muted">
                    {r.scopes.map((s) => SCOPE_WORDS[s].name).join(" · ")}
                    {r.decidedAt !== null ? ` · approved ${day(r.decidedAt)}` : ""}
                  </p>
                  {r.decisionNote !== null && <p className="muted">{r.decisionNote}</p>}
                </div>
                <MakeKeyForm
                  requestId={r.id}
                  agents={holders}
                  checkUrl={r.scopes.includes("payments:create") ? `${apiUrl}/v1/budget` : null}
                />
              </li>
            ))}
          </ul>
        </section>
      )}

      <section className="mg-section" aria-labelledby="keys">
        <h2 id="keys" className="mg-panel-title">
          Keys
        </h2>
        {items.length === 0 ? (
          <div className="mg-empty">
            <span className="mg-empty-icon" aria-hidden="true">
              <KeyIcon />
            </span>
            <p>No keys yet. Ask for one below; once it is approved, you make it here.</p>
          </div>
        ) : (
          <ul className="mg-list">
            {items.map((k) => (
              <li key={k.id}>
                <Link href={`/app/developers/keys/${k.id}`} className="mg-card mg-card--row dv-key">
                  <span className="mg-avatar" aria-hidden="true">
                    <KeyIcon />
                  </span>
                  <span className="dv-card-words">
                    <span className="mg-card-title">
                      <span className="mono">{k.prefix}…</span> · {k.agentName}
                    </span>
                    <span className="muted">
                      {k.scopes.map((s) => SCOPE_WORDS[s].name).join(" · ")} ·{" "}
                      {k.lastUsedAt === null ? "never used" : `used ${formatWhen(k.lastUsedAt)}`}
                    </span>
                  </span>
                  <span
                    className={`mg-chip ${k.revokedAt === null ? "mg-chip--paid" : "mg-chip--blocked"}`}
                  >
                    <span className="mg-chip-dot" aria-hidden="true" />
                    {k.revokedAt === null ? "In use" : "Stopped"}
                  </span>
                  <ArrowIcon className="dv-card-arrow" />
                </Link>
              </li>
            ))}
          </ul>
        )}
      </section>

      <section className="mg-panel" aria-labelledby="ask">
        <h2 id="ask" className="mg-panel-title">
          Ask for a key
        </h2>
        <AskForm mode={workspace.mode} />
      </section>

      <section className="mg-section" aria-labelledby="requests">
        <h2 id="requests" className="mg-panel-title">
          Requests
        </h2>
        {requests.value.items.length === 0 ? (
          <p className="muted">No requests yet.</p>
        ) : (
          <ul className="mg-list mg-list--quiet">
            {requests.value.items.map((r) => (
              <li key={r.id} className="mg-card mg-card--row">
                <div className="mg-card-words">
                  <p className="mg-card-title">{r.purpose}</p>
                  <p className="muted">
                    Asked {day(r.createdAt)} ·{" "}
                    {r.scopes.map((s) => SCOPE_WORDS[s].name).join(" · ")}
                    {r.keyId !== null ? " · key made" : ""}
                  </p>
                  {r.status === "rejected" && r.decisionNote !== null && (
                    <p className="muted">{r.decisionNote}</p>
                  )}
                </div>
                <span className={`mg-chip ${STATUS[r.status].chip}`}>
                  <span className="mg-chip-dot" aria-hidden="true" />
                  {STATUS[r.status].words}
                </span>
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}
