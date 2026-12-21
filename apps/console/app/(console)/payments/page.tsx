import { v1 } from "@ase/contracts";
import type { Metadata } from "next";
import { consoleApi, isError, requireSession, settle } from "../../_lib/console-api";
import { lastFour, when } from "../../_lib/format";
import { Problem, cursor } from "../Problem";
import { OpenPayment } from "./OpenPayment";

export const metadata: Metadata = { title: "Payments" };

type Stage = (typeof v1.CONSOLE_PAYMENT_STAGES)[number];

const STAGE_WORDS: Record<Stage, string> = {
  waiting: "Waiting",
  moving: "On its way",
  paid: "Paid",
  stopped: "Stopped",
  needs_attention: "Needs a look",
};
const RAIL_WORDS = { card: "Card", transfer: "Transfer", bill: "Bill" } as const;
const PERIODS = [
  { days: 1, label: "Today" },
  { days: 7, label: "7 days" },
  { days: 30, label: "30 days" },
] as const;

const one = (v: string | string[] | undefined) => (typeof v === "string" ? v : undefined);
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function href(q: { days: number; stage?: Stage | undefined; workspace?: string | undefined }) {
  const p = new URLSearchParams({ days: String(q.days) });
  if (q.stage !== undefined) p.set("stage", q.stage);
  if (q.workspace !== undefined) p.set("workspace", q.workspace);
  return `/payments?${p.toString()}`;
}

/**
 * Screen 58, by Michael's rule of 21 December: counts and states for every
 * workspace, and a list with no amount, no payee name and only a bank
 * account's last 4 digits. One payment opens with a reason the activity
 * log keeps.
 */
export default async function Payments({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const q = await searchParams;
  const days = PERIODS.find((p) => String(p.days) === one(q["days"]))?.days ?? 7;
  const stage = v1.CONSOLE_PAYMENT_STAGES.find((s) => s === one(q["stage"]));
  const rawWorkspace = one(q["workspace"]);
  const workspace =
    rawWorkspace !== undefined && UUID.test(rawWorkspace) ? rawWorkspace : undefined;
  const before = cursor(q["before"]);

  const api = consoleApi(await requireSession());
  const [counts, list] = await Promise.all([
    api.paymentCounts(days),
    api.payments({
      ...(workspace === undefined ? {} : { workspaceId: workspace }),
      ...(stage === undefined ? {} : { stage }),
      ...(before === undefined ? {} : { before }),
    }),
  ]);
  const c = settle(counts);
  const l = settle(list);
  const total = (k: Exclude<keyof v1.ConsolePaymentCountItem, "workspaceId" | "name" | "mode">) =>
    isError(c) ? 0 : c.items.reduce((sum, w) => sum + w[k], 0);

  return (
    <>
      <h1>Payments</h1>
      <p className="muted">
        How many payments each workspace has, and where they stand. Amounts and payees stay closed:
        open one payment with a reason, which the activity log keeps.
      </p>

      <nav className="tabs" aria-label="Period">
        {PERIODS.map((p) => (
          <a
            key={p.days}
            href={href({ days: p.days, stage, workspace })}
            aria-current={p.days === days ? "page" : undefined}
          >
            {p.label}
          </a>
        ))}
      </nav>

      {isError(c) ? (
        <Problem message={c.error} />
      ) : (
        <>
          <div className="tiles stage-tiles">
            {v1.CONSOLE_PAYMENT_STAGES.map((s, i) => {
              const n = total(s === "needs_attention" ? "needsAttention" : s);
              return (
                <a
                  key={s}
                  className={`tile stage-tile stage-${s}`}
                  href={href({ days, stage: stage === s ? undefined : s, workspace })}
                  aria-current={stage === s ? "page" : undefined}
                  style={{ animationDelay: `${i * 50}ms` }}
                >
                  <div className="label">{STAGE_WORDS[s]}</div>
                  <div className="value">{n}</div>
                </a>
              );
            })}
          </div>

          {c.items.length === 0 ? (
            <p className="empty">No payments in this period.</p>
          ) : (
            <table className="counts">
              <thead>
                <tr>
                  <th>Workspace</th>
                  {v1.CONSOLE_PAYMENT_STAGES.map((s) => (
                    <th key={s} className="num">
                      {STAGE_WORDS[s]}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {c.items.map((w) => (
                  <tr
                    key={w.workspaceId}
                    aria-current={workspace === w.workspaceId ? "true" : undefined}
                  >
                    <td>
                      <a
                        href={href({
                          days,
                          stage,
                          workspace: workspace === w.workspaceId ? undefined : w.workspaceId,
                        })}
                      >
                        {w.name}
                      </a>{" "}
                      <span className="pill">{w.mode === "live" ? "Live" : "Sandbox"}</span>
                    </td>
                    <td className="num">{w.waiting}</td>
                    <td className="num">{w.moving}</td>
                    <td className="num">{w.paid}</td>
                    <td className="num">{w.stopped}</td>
                    <td className={w.needsAttention > 0 ? "num attention" : "num"}>
                      {w.needsAttention}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </>
      )}

      <h2>
        {stage === undefined ? "Latest payments" : STAGE_WORDS[stage]}
        {workspace !== undefined && (
          <>
            {" "}
            <a className="muted small-link" href={href({ days, stage })}>
              in every workspace
            </a>
          </>
        )}
      </h2>
      {isError(l) ? (
        <Problem message={l.error} />
      ) : l.items.length === 0 ? (
        <p className="empty">Nothing here.</p>
      ) : (
        <>
          <table>
            <thead>
              <tr>
                <th>When</th>
                <th>Workspace</th>
                <th>State</th>
                <th>How</th>
                <th>Account</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {l.items.map((p) => (
                <tr key={p.id}>
                  <td className="num">{when(p.createdAt)}</td>
                  <td>
                    {p.workspaceName}{" "}
                    {p.mode === "sandbox" && <span className="pill">Sandbox</span>}
                  </td>
                  <td>
                    <span className={`pill stage-${p.stage}`} title={p.status.replaceAll("_", " ")}>
                      <span className="dot" aria-hidden="true" />
                      {STAGE_WORDS[p.stage]}
                    </span>
                  </td>
                  <td>{RAIL_WORDS[p.rail]}</td>
                  <td className="mono muted">{lastFour(p.accountLast4)}</td>
                  <td>
                    <OpenPayment id={p.id} />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          {l.next !== null && (
            <a
              className="next"
              href={`${href({ days, stage, workspace })}&before=${encodeURIComponent(l.next)}`}
            >
              Older
            </a>
          )}
        </>
      )}
    </>
  );
}
