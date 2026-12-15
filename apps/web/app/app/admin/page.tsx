import Link from "next/link";
import { compact, percentUsed, usdFromMicro, usdInput } from "../../_lib/admin-format";
import { adminApi, type RequestStatus } from "../../_lib/member-api";
import { Problem } from "../_components/Problem";
import { ClaudeControls, RequestCard, SandboxRow } from "./AdminControls";
import "./admin.css";

export const metadata = { title: "Admin · àṣẹ", robots: { index: false, follow: false } };

/** ADR 0015, section 2, in plain words. Shown at the foot of the console. */
const RULES = [
  "Only people in the operators table are admins. Nobody becomes one from a screen; you add rows in the SQL editor.",
  "The API checks that you are an admin on every admin call. Hiding the link is not the protection.",
  "Every admin action is written to a log that cannot be edited.",
  "People sign in first, then ask. Signing in proves the email is theirs; it grants nothing.",
  "A request asks three things: name, what they will build, and company (optional).",
  "One open request per person. After a rejection they can ask again in 30 days.",
  "Approving makes the whole sandbox at once: one agent, $500 a month with approval above $100, ₦2,000,000 of sandbox naira, 50 requests a day. Approving twice makes one sandbox.",
  "Rejecting takes an optional note that only admins see.",
  "Nothing is emailed automatically: after you approve, copy the note and send it yourself.",
  "Pausing stops a sandbox's keys on the next request. Resuming undoes it. Nothing is deleted.",
  "Each sandbox has its own daily limit, from 1 to 500 requests.",
  "When estimated Claude spend this month reaches the monthly limit, or checks are off, new sandbox requests wait for a person instead of asking Claude. Your live workspace is never held.",
  "Removing pauses the sandbox and takes away the person's membership. Their receipts stay, because the receipt chain cannot lose a link.",
  "Claude cost is an estimate from tokens at Haiku 5.5 list prices. Your Anthropic bill is the true figure. Months and days are in UTC.",
] as const;

const TABS: ReadonlyArray<readonly [RequestStatus, string]> = [
  ["pending", "Waiting"],
  ["approved", "Approved"],
  ["rejected", "Rejected"],
];

export default async function AdminPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const params = await searchParams;
  const tab: RequestStatus =
    params["requests"] === "approved" || params["requests"] === "rejected"
      ? params["requests"]
      : "pending";
  const [overview, requests, sandboxes] = await Promise.all([
    adminApi.overview(),
    adminApi.requests(tab),
    adminApi.sandboxes(),
  ]);
  if (!overview.ok) return <Problem result={overview} />;
  if (!requests.ok) return <Problem result={requests} />;
  if (!sandboxes.ok) return <Problem result={sandboxes} />;
  const o = overview.value;
  const used = percentUsed(o.sandboxCostMonthMicroUsd, o.limitMicroUsd);
  const held = !o.checksEnabled || o.sandboxCostMonthMicroUsd >= o.limitMicroUsd;

  return (
    <div className="admin">
      <h1 className="dash-title">
        {o.pending === 0
          ? "No one is waiting for access."
          : `${o.pending} ${o.pending === 1 ? "person is" : "people are"} waiting for access.`}
      </h1>

      <section aria-labelledby="people" className="admin-section">
        <h2 id="people" className="admin-h2">
          People
        </h2>
        <dl className="admin-stats">
          <Stat label="Signed in" value={o.signedIn} />
          <Stat label="Asked for access" value={o.requests} />
          <Stat label="Waiting" value={o.pending} accent={o.pending > 0} />
          <Stat
            label="Sandboxes"
            value={o.sandboxes}
            note={o.paused > 0 ? `${o.paused} paused` : undefined}
          />
        </dl>
        <p className="muted admin-small">
          {o.approved} approved, {o.rejected} rejected. Signed in counts people since this release.
        </p>
      </section>

      <section aria-labelledby="bill" className="admin-section">
        <h2 id="bill" className="admin-h2">
          Claude bill, this month
        </h2>
        <p className="admin-spend">
          <span className="admin-spend-figure">{usdFromMicro(o.sandboxCostMonthMicroUsd)}</span>
          <span className="muted"> of {usdFromMicro(o.limitMicroUsd)} for sandboxes</span>
        </p>
        <div
          className="admin-bar"
          role="progressbar"
          aria-label="Sandbox Claude spend against the monthly limit"
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={used}
          data-full={held}
        >
          <span style={{ width: `${used}%` }} />
        </div>
        {held && (
          <p className="admin-alert" role="status">
            {o.checksEnabled
              ? "The limit is reached. New sandbox requests wait for a person instead of asking Claude."
              : "Claude checks are off. New sandbox requests wait for a person."}
          </p>
        )}
        <dl className="admin-facts">
          <div>
            <dt>Checks today</dt>
            <dd>{compact(o.callsToday)}</dd>
          </div>
          <div>
            <dt>Checks this month</dt>
            <dd>{compact(o.callsMonth)}</dd>
          </div>
          <div>
            <dt>Tokens in / out</dt>
            <dd>
              {compact(o.inputTokensMonth)} / {compact(o.outputTokensMonth)}
            </dd>
          </div>
          <div>
            <dt>All workspaces</dt>
            <dd>{usdFromMicro(o.costMonthMicroUsd)}</dd>
          </div>
        </dl>
        <ClaudeControls limitText={usdInput(o.limitMicroUsd)} checksEnabled={o.checksEnabled} />
      </section>

      <section aria-labelledby="requests" className="admin-section">
        <h2 id="requests" className="admin-h2">
          Requests
        </h2>
        <nav className="admin-tabs" aria-label="Requests">
          {TABS.map(([key, label]) => (
            <Link
              key={key}
              href={key === "pending" ? "/app/admin" : `/app/admin?requests=${key}`}
              aria-current={tab === key ? "page" : undefined}
              scroll={false}
            >
              {label}
              {key === "pending" && o.pending > 0 ? ` (${o.pending})` : ""}
            </Link>
          ))}
        </nav>
        {requests.value.items.length === 0 ? (
          <p className="empty">
            {tab === "pending"
              ? "Nothing waiting."
              : `No ${TABS.find((t) => t[0] === tab)?.[1].toLowerCase()} requests.`}
          </p>
        ) : (
          <ul className="admin-list">
            {requests.value.items.map((r) => (
              <RequestCard key={r.id} item={r} />
            ))}
          </ul>
        )}
      </section>

      <section aria-labelledby="sandboxes" className="admin-section">
        <h2 id="sandboxes" className="admin-h2">
          Sandboxes
        </h2>
        {sandboxes.value.items.length === 0 ? (
          <p className="empty">No sandboxes yet. Approving a request makes one.</p>
        ) : (
          <ul className="admin-list">
            {sandboxes.value.items.map((s) => (
              <SandboxRow key={s.workspaceId} item={s} />
            ))}
          </ul>
        )}
      </section>

      <details className="admin-section admin-rules">
        <summary className="admin-h2">The rules this console follows</summary>
        <ol>
          {RULES.map((rule) => (
            <li key={rule}>{rule}</li>
          ))}
        </ol>
      </details>
    </div>
  );
}

function Stat({
  label,
  value,
  note,
  accent = false,
}: {
  label: string;
  value: number;
  note?: string | undefined;
  accent?: boolean;
}) {
  return (
    <div className="admin-stat" data-accent={accent}>
      <dt>{label}</dt>
      <dd>
        {compact(value)}
        {note !== undefined && <span className="muted admin-stat-note"> {note}</span>}
      </dd>
    </div>
  );
}
