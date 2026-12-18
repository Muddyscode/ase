import type { Metadata } from "next";
import { consoleApi, isError, requireSession, settle } from "../../_lib/console-api";
import { when } from "../../_lib/format";
import { Problem, cursor } from "../Problem";

export const metadata: Metadata = { title: "Activity log" };

/** Screen 38. Every operator change, newest first; nothing here can be edited or removed (rule 47). */
export default async function Activity({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const before = cursor((await searchParams)["before"]);
  const list = settle(await consoleApi(await requireSession()).actions(before));
  return (
    <>
      <h1>Activity log</h1>
      <p className="muted">Every change made in the console, newest first. It cannot be edited.</p>
      {isError(list) ? (
        <Problem message={list.error} />
      ) : list.items.length === 0 ? (
        <p className="empty">Nothing yet.</p>
      ) : (
        <>
          <table>
            <thead>
              <tr>
                <th>When</th>
                <th>What</th>
                <th>On</th>
                <th>Details</th>
              </tr>
            </thead>
            <tbody>
              {list.items.map((a) => (
                <tr key={a.id}>
                  <td className="num">{when(a.at)}</td>
                  <td>{a.action.replaceAll("_", " ")}</td>
                  <td className="mono muted">{a.targetId ?? ""}</td>
                  <td className="mono muted" style={{ maxWidth: 360, wordBreak: "break-word" }}>
                    {Object.keys(a.details).length === 0 ? "" : JSON.stringify(a.details)}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          {list.next !== null && (
            <a className="next" href={`/activity?before=${encodeURIComponent(list.next)}`}>
              Older
            </a>
          )}
        </>
      )}
    </>
  );
}
