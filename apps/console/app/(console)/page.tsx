import type { Metadata } from "next";
import { consoleApi, isError, requireSession, settle } from "../_lib/console-api";
import { compact, usd } from "../_lib/format";
import { Problem } from "./Problem";

export const metadata: Metadata = { title: "Overview" };

/** Screen 34. */
export default async function Overview() {
  const o = settle(await consoleApi(await requireSession()).overview());
  return (
    <>
      <h1>Overview</h1>
      <p className="muted">Today, across every workspace. Times are Lagos time.</p>
      {isError(o) ? (
        <Problem message={o.error} />
      ) : (
        <div className="tiles">
          <Tile label="Workspaces" value={compact(o.workspaces)} />
          <Tile label="Payments today" value={compact(o.paymentsToday)} />
          <Tile
            label="API key requests waiting"
            value={compact(o.waitingKeyRequests)}
            href="/keys"
          />
          <Tile
            label="Claude spend today"
            value={usd(o.claudeSpendToday.minor)}
            money
            href="/claude"
          />
        </div>
      )}
    </>
  );
}

function Tile({
  label,
  value,
  money,
  href,
}: {
  label: string;
  value: string;
  money?: boolean;
  href?: string;
}) {
  const body = (
    <>
      <div className="label">{label}</div>
      <div className={money === true ? "value money" : "value"}>{value}</div>
    </>
  );
  return href === undefined ? (
    <div className="tile">{body}</div>
  ) : (
    <a className="tile" href={href} style={{ textDecoration: "none" }}>
      {body}
    </a>
  );
}
