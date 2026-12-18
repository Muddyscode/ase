import Link from "next/link";
import { redirect } from "next/navigation";
import { ArrowIcon, KeyIcon, WebhookIcon } from "../../_components/Icons";
import { currentWorkspace, developerApi } from "../../_lib/member-api";
import { readConfig } from "../../_lib/settings";
import { Problem } from "../_components/Problem";
import { DevNav } from "./DevNav";
import { managesWebhooks, seesKeys } from "./words";
import "../_components/manage.css";
import "./developers.css";

export const metadata = { title: "Developers · àṣẹ", robots: { index: false, follow: false } };

const count = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/**
 * Screen 29: where an agent's access starts. Keys and requests on one card,
 * webhooks on the other, and the one header every call carries. Owners and
 * developers only (rule 5); the API checks again.
 */
export default async function DevelopersPage() {
  const current = await currentWorkspace();
  if (current === null) redirect("/app");
  const { workspace, role } = current;
  if (!seesKeys(role)) return <NotYours />;
  const hooksAllowed = managesWebhooks(role, workspace.mode);

  const [keys, requests, hooks] = await Promise.all([
    developerApi.keys(workspace.id),
    developerApi.requests(workspace.id),
    hooksAllowed ? developerApi.webhooks(workspace.id) : Promise.resolve(null),
  ]);
  if (!keys.ok) return <Problem result={keys} />;
  if (!requests.ok) return <Problem result={requests} />;

  const live = keys.value.items.filter((k) => k.revokedAt === null).length;
  const waiting = requests.value.items.filter((r) => r.status === "waiting").length;
  const ready = requests.value.items.filter((r) => r.status === "approved" && r.keyId === null);
  const on = hooks?.ok === true ? hooks.value.items.filter((h) => h.disabledAt === null).length : 0;
  const apiUrl = readConfig()?.apiUrl ?? "https://ase-api.vercel.app";

  return (
    <div className="mg">
      <header className="mg-head">
        <h1 className="dash-title">Developers</h1>
        <p className="lede muted">
          {workspace.mode === "live"
            ? "Keys let your agents ask àṣẹ to pay. This workspace moves real money, so every key is approved first."
            : "Keys let your agents ask àṣẹ to pay. This is a sandbox: nothing here moves real money."}
        </p>
      </header>
      <DevNav active="overview" webhooks={hooksAllowed} />

      {ready.length > 0 && (
        <Link href="/app/developers/keys#ready" className="dv-ready">
          <KeyIcon className="dv-ready-icon" />
          <span>
            {ready.length === 1
              ? "A key request was approved. Make the key now."
              : `${ready.length} key requests were approved. Make the keys now.`}
          </span>
          <ArrowIcon className="dv-ready-arrow" />
        </Link>
      )}

      <ul className="dv-cards">
        <li>
          <Link href="/app/developers/keys" className="dv-card">
            <span className="mg-avatar" aria-hidden="true">
              <KeyIcon />
            </span>
            <span className="dv-card-words">
              <span className="mg-card-title">Keys</span>
              <span className="muted">
                {count(live, "key in use", "keys in use")}
                {waiting > 0 ? ` · ${count(waiting, "request", "requests")} waiting` : ""}
              </span>
            </span>
            <ArrowIcon className="dv-card-arrow" />
          </Link>
        </li>
        {hooksAllowed && (
          <li>
            <Link href="/app/developers/webhooks" className="dv-card">
              <span className="mg-avatar" aria-hidden="true">
                <WebhookIcon />
              </span>
              <span className="dv-card-words">
                <span className="mg-card-title">Webhooks</span>
                <span className="muted">
                  {hooks?.ok === true
                    ? count(on, "address told about payments", "addresses told about payments")
                    : "Tell your server when a payment changes"}
                </span>
              </span>
              <ArrowIcon className="dv-card-arrow" />
            </Link>
          </li>
        )}
      </ul>

      <section className="mg-section" aria-labelledby="how">
        <h2 id="how" className="mg-panel-title">
          How an agent uses its key
        </h2>
        <p className="muted dv-lede">
          Every call sends the key as a bearer token. The key only does what it was approved for,
          inside your rules. Setup for Claude Desktop, Claude Code and plain REST is in the{" "}
          <Link href="/docs">docs</Link>.
        </p>
        <div className="dv-code">
          <code className="mono">{`curl ${apiUrl}/v1/budget -H "Authorization: Bearer ase_sk_..."`}</code>
        </div>
      </section>
    </div>
  );
}

function NotYours() {
  return (
    <div className="mg">
      <header className="mg-head">
        <h1 className="dash-title">Developers</h1>
      </header>
      <div className="mg-empty">
        <p>Only owners and developers work with keys.</p>
        <p className="muted">
          Ask an owner to add you as a developer if you set up this workspace&apos;s agents.
        </p>
      </div>
    </div>
  );
}
