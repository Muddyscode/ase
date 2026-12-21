import Link from "next/link";
import { workspaceApi } from "../../_lib/member-api";
import { formatWhen } from "../../_lib/wire";
import { Problem } from "../_components/Problem";
import { canApprove, canSeePayees, type HomeProps } from "./Home";
import { count, payments, totals, windowWords } from "./format";
import { Quiet, Section, StageBar } from "./Parts";
import { RunwayCard } from "./RunwayCard";
import { ApprovalRow, PayeeRow, PaymentRow } from "./rows";

/**
 * Screen 47: a business's payments desk. The inbox first, then who it pays
 * and what has been paid. Owners also see the workspace's state; payers never
 * see settings, billing or keys.
 */
export async function DeskHome({ workspace, role, nowMs }: HomeProps) {
  const approver = canApprove(role);
  const [summary, approvals, waitingList, payees, paid] = await Promise.all([
    workspaceApi.summary(workspace.id, "month"),
    approver ? workspaceApi.approvals(workspace.id) : Promise.resolve(null),
    // Payers and finance viewers can't answer, but can see what is waiting.
    approver
      ? Promise.resolve(null)
      : workspaceApi.payments(workspace.id, { state: "awaiting_approval", limit: 5 }),
    canSeePayees(role) ? workspaceApi.payees(workspace.id) : Promise.resolve(null),
    workspaceApi.payments(workspace.id, { state: "settled", limit: 5 }),
  ]);
  if (!summary.ok) return <Problem result={summary} />;
  const s = summary.value;
  const waitingCount = count(s.now.waiting);
  const mine = approvals?.ok === true ? approvals.value.items : null;

  const title =
    mine !== null
      ? mine.length === 0
        ? "Nothing is waiting for you."
        : `${payments(mine.length)} waiting for you.`
      : waitingCount === 0
        ? "Nothing is waiting for an answer."
        : `${payments(waitingCount)} waiting for an answer.`;

  return (
    <div className="hm">
      <header className="hm-hero">
        <p className="hm-eyebrow">{workspace.name} · Payments desk</p>
        <h1 className="hm-title">{title}</h1>
        <p className="hm-lede">
          {s.paid.length === 0
            ? `Nothing paid yet this month, ${windowWords(s.from, s.to)}.`
            : `Paid this month, ${windowWords(s.from, s.to)}: ${totals(s.paid)}.`}
        </p>
        <StageBar
          parts={[
            { stage: "waiting", count: waitingCount, label: "Waiting" },
            { stage: "moving", count: count(s.now.moving), label: "On its way" },
            { stage: "attention", count: count(s.now.attention), label: "Needs a look" },
          ]}
        />
      </header>

      <Section title="Inbox" index={0}>
        {approvals !== null ? (
          approvals.ok ? (
            approvals.value.items.length === 0 ? (
              <Quiet>Every payment has an answer.</Quiet>
            ) : (
              <ul className="hm-list">
                {approvals.value.items.slice(0, 5).map((a) => (
                  <ApprovalRow key={a.intentId} item={a} nowMs={nowMs} />
                ))}
              </ul>
            )
          ) : (
            <Quiet>{approvals.message}</Quiet>
          )
        ) : waitingList?.ok === true ? (
          waitingList.value.items.length === 0 ? (
            <Quiet>Nothing is waiting for an answer.</Quiet>
          ) : (
            <ul className="hm-list">
              {waitingList.value.items.map((p) => (
                <PaymentRow key={p.intentId} item={p} />
              ))}
            </ul>
          )
        ) : (
          <Quiet>The inbox could not be read just now.</Quiet>
        )}
      </Section>

      {payees !== null && (
        <Section title="Payees" index={1}>
          {payees.ok ? (
            payees.value.items.length === 0 ? (
              <Quiet>No payees yet.</Quiet>
            ) : (
              <ul className="hm-list">
                {payees.value.items.slice(0, 5).map((p) => (
                  <PayeeRow key={p.id} item={p} nowMs={nowMs} />
                ))}
              </ul>
            )
          ) : (
            <Quiet>{payees.message}</Quiet>
          )}
        </Section>
      )}

      <Section title="Paid lately" index={2} more={{ href: "/app/receipts", label: "Receipts" }}>
        {paid.ok ? (
          paid.value.items.length === 0 ? (
            <Quiet>Nothing has been paid yet.</Quiet>
          ) : (
            <ul className="hm-list">
              {paid.value.items.map((p) => (
                <PaymentRow key={p.intentId} item={p} />
              ))}
            </ul>
          )
        ) : (
          <Quiet>{paid.message}</Quiet>
        )}
      </Section>

      {role === "owner" && (
        <Section title="Workspace" index={3}>
          <dl className="hm-facts">
            <div>
              <dt>Mode</dt>
              <dd>{workspace.mode === "live" ? "Live" : "Sandbox"}</dd>
            </div>
            <div>
              <dt>Agents</dt>
              <dd>
                {workspace.pause.paused
                  ? workspace.pause.until === null
                    ? "Paused until someone resumes them"
                    : `Paused until ${formatWhen(workspace.pause.until)}`
                  : "Working"}
              </dd>
            </div>
          </dl>
          <Link href="/app/developers" className="hm-more">
            Agents and keys
          </Link>
        </Section>
      )}
      <RunwayCard workspaceId={workspace.id} role={role} index={4} />
    </div>
  );
}
