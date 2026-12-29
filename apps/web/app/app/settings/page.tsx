import Link from "next/link";
import { redirect } from "next/navigation";
import { ArrowIcon, BellIcon, InvoiceIcon, SettingsIcon } from "../../_components/Icons";
import { accountApi, currentWorkspace, workspaceApi } from "../../_lib/member-api";
import { formatAmount } from "../../_lib/wire";
import { ROLE_WORDS } from "../people/roles";
import { AudienceForm, NameForm, RefillForm } from "./SettingsForms";
import { AUDIENCE_WORDS } from "./words";
import "../_components/manage.css";
import "./settings.css";

export const metadata = { title: "Settings · àṣẹ" };

/**
 * Screen 31: the workspace (its name, who it is for, sandbox or live) and
 * you (email, role, limit), with the way to notices and the plan. Only
 * owners change the workspace; the API checks that on every save.
 */
export default async function SettingsPage() {
  const current = await currentWorkspace();
  if (current === null) redirect("/app");
  const { workspace, role } = current;
  const isOwner = role === "owner";
  const seesBilling = isOwner || role === "finance_viewer";

  const [account, me] = await Promise.all([accountApi.get(), workspaceApi.me()]);
  const email = account.ok ? account.value.email : null;
  const mine = me.ok ? me.value.workspaces.find((w) => w.workspaceId === workspace.id) : undefined;
  const limit = mine?.approvalLimit ?? null;
  const live = workspace.mode === "live";

  return (
    <div className="mg st">
      <header className="mg-head">
        <h1 className="dash-title">Settings</h1>
        <p className="lede muted">
          {isOwner
            ? "Your workspace and your account. Changes here apply to everyone in the workspace."
            : "Your workspace and your account. Only owners change the workspace."}
        </p>
      </header>

      <section className="mg-section" aria-labelledby="workspace">
        <h2 id="workspace" className="mg-panel-title">
          This workspace
        </h2>
        <dl className="st-facts">
          <div>
            <dt>Name</dt>
            <dd>{workspace.name}</dd>
          </div>
          <div>
            <dt>For</dt>
            <dd>
              {workspace.audience === null
                ? "Not chosen yet"
                : AUDIENCE_WORDS[workspace.audience].name}
            </dd>
          </div>
          <div>
            <dt>Money</dt>
            <dd>
              <span className={`mg-chip ${live ? "mg-chip--paid" : "mg-chip--wait"}`}>
                <span className="mg-chip-dot" aria-hidden="true" />
                {live ? "Live" : "Sandbox"}
              </span>
              <span className="muted st-fact-note">
                {live ? "Payments move real money." : "Payments are practice; no money moves."}
              </span>
            </dd>
          </div>
        </dl>
      </section>

      {isOwner && (
        <section className="mg-panel" aria-labelledby="rename">
          <h2 id="rename" className="mg-panel-title">
            Change the name
          </h2>
          <NameForm name={workspace.name} />
        </section>
      )}

      {isOwner && (
        <section className="mg-panel" aria-labelledby="audience">
          <h2 id="audience" className="mg-panel-title">
            Who it&apos;s for
          </h2>
          {workspace.audienceChangeable ? (
            <AudienceForm audience={workspace.audience} />
          ) : (
            <p className="muted">
              This is fixed now, because the workspace&apos;s first live payment has gone through.
            </p>
          )}
        </section>
      )}

      {isOwner && !live && (
        <section className="mg-panel" aria-labelledby="refill">
          <h2 id="refill" className="mg-panel-title">
            Sandbox money
          </h2>
          <RefillForm />
        </section>
      )}

      <section className="mg-section" aria-labelledby="you">
        <h2 id="you" className="mg-panel-title">
          You
        </h2>
        <dl className="st-facts">
          <div>
            <dt>Email</dt>
            <dd className="mono">{email ?? "Not shared"}</dd>
          </div>
          <div>
            <dt>Role</dt>
            <dd>
              <span className={`mg-role mg-role--${role === "finance_viewer" ? "finance" : role}`}>
                {ROLE_WORDS[role].name}
              </span>
              <span className="muted st-fact-note">{ROLE_WORDS[role].does}</span>
            </dd>
          </div>
          {limit !== null && (
            <div>
              <dt>You approve up to</dt>
              <dd className="mono">{formatAmount(limit)}</dd>
            </div>
          )}
        </dl>
        <form action="/auth/sign-out" method="post" className="st-signout">
          <button type="submit" className="button button--secondary">
            <span className="button-label">
              <span>Sign out</span>
              <span aria-hidden="true">Sign out</span>
            </span>
          </button>
        </form>
      </section>

      <nav className="mg-section" aria-label="More settings">
        <ul className="mg-list">
          <li>
            <Link href="/app/notifications" className="mg-card mg-card--row st-go">
              <span className="mg-avatar">
                <BellIcon />
              </span>
              <span className="mg-card-words">
                <span className="mg-card-title">Notifications</span>
                <span className="muted">What reaches you, and when.</span>
              </span>
              <ArrowIcon className="st-arrow" />
            </Link>
          </li>
          {seesBilling && (
            <li>
              <Link href="/app/billing" className="mg-card mg-card--row st-go">
                <span className="mg-avatar">
                  <InvoiceIcon />
                </span>
                <span className="mg-card-words">
                  <span className="mg-card-title">Plan and invoices</span>
                  <span className="muted">What àṣẹ costs this workspace.</span>
                </span>
                <ArrowIcon className="st-arrow" />
              </Link>
            </li>
          )}
          <li>
            <Link href="/app/rules" className="mg-card mg-card--row st-go">
              <span className="mg-avatar">
                <SettingsIcon />
              </span>
              <span className="mg-card-words">
                <span className="mg-card-title">Rules</span>
                <span className="muted">Who approves, and what agents may spend.</span>
              </span>
              <ArrowIcon className="st-arrow" />
            </Link>
          </li>
        </ul>
      </nav>
    </div>
  );
}
