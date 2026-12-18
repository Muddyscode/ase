import Link from "next/link";
import { redirect } from "next/navigation";
import { currentWorkspace, developerApi } from "../../../../_lib/member-api";
import { readConfig } from "../../../../_lib/settings";
import { formatAmount, formatWhen } from "../../../../_lib/wire";
import { Problem } from "../../../_components/Problem";
import { day, SCOPE_WORDS, seesKeys } from "../../words";
import { KeyActions } from "./KeyActions";
import "../../../_components/manage.css";
import "../../developers.css";

export const metadata = { title: "Key · àṣẹ", robots: { index: false, follow: false } };

/**
 * Screen 53: one key. What it may do, its limits and when it was last used.
 * Only owners make a new one or stop it (rule 42); the secret never shows
 * again.
 */
export default async function KeyPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const current = await currentWorkspace();
  if (current === null) redirect("/app");
  const { workspace, role } = current;
  if (!seesKeys(role)) redirect("/app/developers");
  const keys = await developerApi.keys(workspace.id);
  if (!keys.ok) return <Problem result={keys} />;
  const k = keys.value.items.find((i) => i.id === id);
  if (k === undefined) {
    return (
      <div className="mg-empty">
        <p>No key with that id in your workspace.</p>
        <Link href="/app/developers/keys">Back to the keys</Link>
      </div>
    );
  }
  const stopped = k.revokedAt !== null;
  const apiUrl = readConfig()?.apiUrl ?? "https://ase-api.vercel.app";
  const limit = (m: typeof k.limitPerPayment) => (m === null ? "No limit" : formatAmount(m));

  return (
    <div className="mg">
      <p className="dv-back">
        <Link href="/app/developers/keys">Keys</Link>
      </p>
      <header className="mg-head">
        <h1 className="dash-title">
          <span className="mono">{k.prefix}…</span>
        </h1>
        <p className="lede muted">
          Held by {k.agentName}. {stopped ? `Stopped ${day(k.revokedAt!)}.` : "In use."}
        </p>
      </header>

      <dl className="dv-facts">
        <div>
          <dt>Money</dt>
          <dd>{k.environment === "live" ? "Live" : "Sandbox"}</dd>
        </div>
        <div>
          <dt>May</dt>
          <dd>{k.scopes.map((s) => SCOPE_WORDS[s].name).join(", ")}</dd>
        </div>
        <div>
          <dt>One payment</dt>
          <dd className="mono">{limit(k.limitPerPayment)}</dd>
        </div>
        <div>
          <dt>Each day</dt>
          <dd className="mono">{limit(k.limitPerDay)}</dd>
        </div>
        <div>
          <dt>Requests a minute</dt>
          <dd className="mono">
            {k.limitRequestsPerMinute === null ? "No limit" : k.limitRequestsPerMinute}
          </dd>
        </div>
        <div>
          <dt>Made</dt>
          <dd>{day(k.createdAt)}</dd>
        </div>
        <div>
          <dt>Last used</dt>
          <dd>{k.lastUsedAt === null ? "Never" : formatWhen(k.lastUsedAt)}</dd>
        </div>
      </dl>
      <p className="mg-hint muted">
        Your rules still decide every payment; these limits stop the key sooner.
      </p>

      {!stopped &&
        (role === "owner" ? (
          <section className="mg-panel" aria-labelledby="change">
            <h2 id="change" className="mg-panel-title">
              Make a new key or stop this one
            </h2>
            <KeyActions
              keyId={k.id}
              agentName={k.agentName}
              checkUrl={k.scopes.includes("payments:create") ? `${apiUrl}/v1/budget` : null}
            />
          </section>
        ) : (
          <p className="muted">Only owners make a new key or stop one.</p>
        ))}
    </div>
  );
}
