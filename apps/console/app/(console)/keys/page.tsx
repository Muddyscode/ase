import { v1 } from "@ase/contracts";
import type { Metadata } from "next";
import { consoleApi, isError, requireSession, settle } from "../../_lib/console-api";
import { when } from "../../_lib/format";
import { Submit } from "../../_components/Submit";
import { decideKeyRequest } from "../actions";
import { ActionForm } from "../ActionForm";
import { Problem, Tabs, cursor, pick } from "../Problem";

export const metadata: Metadata = { title: "API key requests" };

const TABS = [
  { value: "waiting", label: "Waiting" },
  { value: "approved", label: "Approved" },
  { value: "rejected", label: "Turned down" },
] as const;

const SOURCE = {
  app: "From the dashboard",
  public_page: "From the website",
  onboarding: "At sign-up",
};

const BAND: Record<v1.MonthlyPaymentBand, string> = {
  under_100: "Under 100 payments a month",
  "100_to_1000": "100 to 1,000 payments a month",
  "1000_to_10000": "1,000 to 10,000 payments a month",
  over_10000: "Over 10,000 payments a month",
};

/**
 * Screen 56. Approving never makes a key: an owner or developer of the
 * workspace makes it and sees it once (unit 26). A request from the
 * website has no workspace yet, so approving it names one.
 */
export default async function Keys({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const q = await searchParams;
  const status = pick(q["status"], v1.KEY_REQUEST_STATUSES, "waiting");
  const before = cursor(q["before"]);
  const list = settle(await consoleApi(await requireSession()).keyRequests(status, before));
  return (
    <>
      <h1>API key requests</h1>
      <p className="muted">Who asked for a key, for what, and on which workspace.</p>
      <Tabs base="/keys" current={status} options={TABS} />
      {isError(list) ? (
        <Problem message={list.error} />
      ) : list.items.length === 0 ? (
        <p className="empty">Nothing here.</p>
      ) : (
        <>
          <table>
            <thead>
              <tr>
                <th>Who</th>
                <th>What for</th>
                <th>Asked</th>
                <th>{status === "waiting" ? "Decide" : "Decided"}</th>
              </tr>
            </thead>
            <tbody>
              {list.items.map((r) => (
                <tr key={r.id}>
                  <td>
                    {r.contactName ?? "No name given"}
                    <div className="muted">{r.contactEmail ?? "no email"}</div>
                    {r.company !== null && <div className="muted">{r.company}</div>}
                    <div className="muted">{SOURCE[r.source]}</div>
                  </td>
                  <td style={{ maxWidth: 340 }}>
                    {r.purpose}
                    {r.framework !== null && <div className="muted">Builds with {r.framework}</div>}
                    {r.monthlyPayments !== null && (
                      <div className="muted">{BAND[r.monthlyPayments]}</div>
                    )}
                    {r.callbackUrl !== null && (
                      // Shown as text, never as a link: nobody has checked it.
                      <div className="muted mono">Callback {r.callbackUrl}</div>
                    )}
                    <div className="muted">
                      {r.environment} key, {r.scopes.join(", ")}
                    </div>
                    <div className="muted mono">
                      {r.workspaceId === null ? "no workspace yet" : r.workspaceId}
                    </div>
                  </td>
                  <td className="num">{when(r.createdAt)}</td>
                  <td>
                    {r.status === "waiting" ? (
                      <ActionForm action={decideKeyRequest}>
                        <input type="hidden" name="id" value={r.id} />
                        {r.workspaceId === null && (
                          <>
                            <label htmlFor={`ws-${r.id}`}>Workspace id, to approve</label>
                            <input id={`ws-${r.id}`} name="workspaceId" type="text" />
                          </>
                        )}
                        <label htmlFor={`note-${r.id}`} style={{ marginTop: 8 }}>
                          Note (needed to turn it down)
                        </label>
                        <input id={`note-${r.id}`} name="note" type="text" maxLength={500} />
                        <div className="row-actions" style={{ marginTop: 8 }}>
                          <Submit className="primary small" name="decision" value="approve">
                            Approve
                          </Submit>
                          <Submit className="small" name="decision" value="reject">
                            Turn down
                          </Submit>
                        </div>
                      </ActionForm>
                    ) : (
                      <>
                        <span className="num">{when(r.decidedAt)}</span>
                        {r.decisionNote !== null && <div className="muted">{r.decisionNote}</div>}
                        {r.keyId !== null && <div className="muted">Key made</div>}
                      </>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          {list.next !== null && (
            <a
              className="next"
              href={`/keys?status=${status}&before=${encodeURIComponent(list.next)}`}
            >
              Older
            </a>
          )}
        </>
      )}
    </>
  );
}
