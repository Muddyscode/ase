import { v1 } from "@ase/contracts";
import type { Metadata } from "next";
import { consoleApi, isError, requireSession, settle } from "../../_lib/console-api";
import { when } from "../../_lib/format";
import { decideSandboxRequest } from "../actions";
import { ActionForm } from "../ActionForm";
import { Submit } from "../../_components/Submit";
import { Problem, Tabs, pick } from "../Problem";

export const metadata: Metadata = { title: "Sandbox requests" };

const TABS = [
  { value: "waiting", label: "Waiting" },
  { value: "approved", label: "Approved" },
  { value: "rejected", label: "Turned down" },
] as const;

/** Screen 35. Waiting requests are oldest first (rule 7). */
export default async function Requests({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const status = pick((await searchParams)["status"], v1.SANDBOX_REQUEST_STATUSES, "waiting");
  const list = settle(await consoleApi(await requireSession()).sandboxRequests(status));
  return (
    <>
      <h1>Sandbox requests</h1>
      <p className="muted">People who signed in and asked to try Àṣẹ.</p>
      <Tabs base="/requests" current={status} options={TABS} />
      {isError(list) ? (
        <Problem message={list.error} />
      ) : list.items.length === 0 ? (
        <p className="empty">Nothing here.</p>
      ) : (
        <table>
          <thead>
            <tr>
              <th>Who</th>
              <th>Building</th>
              <th>Asked</th>
              <th>{status === "waiting" ? "Decide" : "Decided"}</th>
            </tr>
          </thead>
          <tbody>
            {list.items.map((r) => (
              <tr key={r.id}>
                <td>
                  {r.name}
                  <div className="muted">{r.email ?? "no email"}</div>
                  {r.company !== null && <div className="muted">{r.company}</div>}
                </td>
                <td style={{ maxWidth: 360 }}>{r.building}</td>
                <td className="num">{when(r.createdAt)}</td>
                <td>
                  {r.status === "waiting" ? (
                    <ActionForm action={decideSandboxRequest}>
                      <input type="hidden" name="id" value={r.id} />
                      <label htmlFor={`note-${r.id}`}>Note, if you turn it down</label>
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
                      {r.note !== null && <div className="muted">{r.note}</div>}
                    </>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </>
  );
}
