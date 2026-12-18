import type { Metadata } from "next";
import { consoleApi, isError, requireSession, settle } from "../../_lib/console-api";
import { usd, when } from "../../_lib/format";
import { Submit } from "../../_components/Submit";
import { changeSandbox } from "../actions";
import { ActionForm, ArmedButton } from "../ActionForm";
import { Problem } from "../Problem";

export const metadata: Metadata = { title: "People and sandboxes" };

/** Screen 36. */
export default async function People() {
  const list = settle(await consoleApi(await requireSession()).sandboxes());
  return (
    <>
      <h1>People and sandboxes</h1>
      <p className="muted">Every sandbox, its owner, and what it used this month.</p>
      {isError(list) ? (
        <Problem message={list.error} />
      ) : list.items.length === 0 ? (
        <p className="empty">No sandboxes yet.</p>
      ) : (
        <table>
          <thead>
            <tr>
              <th>Sandbox</th>
              <th>Payments today</th>
              <th>This month</th>
              <th>Daily limit</th>
              <th>Change</th>
            </tr>
          </thead>
          <tbody>
            {list.items.map((s) => (
              <tr key={s.workspaceId}>
                <td>
                  {s.name}
                  <div className="muted">{s.ownerEmail ?? "no owner email"}</div>
                  <span className={`pill ${s.status}`}>{s.status}</span>
                  <div className="muted">Last active {when(s.lastActivityAt)}</div>
                </td>
                <td className="num">
                  {s.paymentsToday} of {s.dailyLimit}
                </td>
                <td className="num">
                  {s.paymentsMonth} payments
                  <div>{s.claudeCallsMonth} Claude calls</div>
                  <div className="money">{usd(s.claudeSpendMonth.minor)}</div>
                </td>
                <td>
                  {s.status !== "removed" && (
                    <ActionForm action={changeSandbox} className="inline">
                      <input type="hidden" name="workspaceId" value={s.workspaceId} />
                      <input type="hidden" name="step" value="limit" />
                      <input
                        name="dailyLimit"
                        type="number"
                        min={1}
                        max={500}
                        defaultValue={s.dailyLimit}
                        aria-label={`Daily limit for ${s.name}`}
                      />
                      <Submit className="small">Save</Submit>
                    </ActionForm>
                  )}
                </td>
                <td>
                  {s.status !== "removed" && (
                    <ActionForm action={changeSandbox} className="row-actions">
                      <input type="hidden" name="workspaceId" value={s.workspaceId} />
                      {s.status === "active" ? (
                        <Submit className="small" name="step" value="pause">
                          Pause
                        </Submit>
                      ) : (
                        <Submit className="small" name="step" value="resume">
                          Resume
                        </Submit>
                      )}
                      <ArmedButton name="step" value="remove" armed="Press again to remove">
                        Remove
                      </ArmedButton>
                    </ActionForm>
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
