import type { Metadata } from "next";
import { consoleApi, isError, requireSession, settle } from "../../_lib/console-api";
import { when } from "../../_lib/format";
import { Problem, cursor } from "../Problem";

export const metadata: Metadata = { title: "Workspaces" };

/** Screen 57. Newest first; the console reads every workspace but never its money. */
export default async function Workspaces({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const before = cursor((await searchParams)["before"]);
  const list = settle(await consoleApi(await requireSession()).workspaces(before));
  return (
    <>
      <h1>Workspaces</h1>
      <p className="muted">Every workspace, newest first.</p>
      {isError(list) ? (
        <Problem message={list.error} />
      ) : list.items.length === 0 ? (
        <p className="empty">No workspaces yet.</p>
      ) : (
        <>
          <table>
            <thead>
              <tr>
                <th>Name</th>
                <th>Mode</th>
                <th>For</th>
                <th>Members</th>
                <th>Since</th>
              </tr>
            </thead>
            <tbody>
              {list.items.map((w) => (
                <tr key={w.id}>
                  <td>
                    {w.name}
                    <div className="muted mono">{w.id}</div>
                  </td>
                  <td>
                    {w.mode}
                    {w.paused && <span className="pill paused"> paused</span>}
                  </td>
                  <td>{w.audience ?? "not chosen"}</td>
                  <td className="num">{w.members}</td>
                  <td className="num">{when(w.createdAt)}</td>
                </tr>
              ))}
            </tbody>
          </table>
          {list.next !== null && (
            <a className="next" href={`/workspaces?before=${encodeURIComponent(list.next)}`}>
              Older
            </a>
          )}
        </>
      )}
    </>
  );
}
