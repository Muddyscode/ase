import { workspaceApi } from "../../_lib/member-api";
import { formatMinor } from "../../_lib/money";
import { Problem } from "../_components/Problem";
import { canApprove, type HomeProps } from "./Home";
import { count, paidInNaira, payments, totals, windowWords } from "./format";
import { Quiet, Section, StageBar } from "./Parts";
import { ApprovalRow, PaymentRow } from "./rows";
import { RunwayCard } from "./RunwayCard";

/**
 * Screen 46: a founder's month. What went out, what is still in play, the
 * dollar bills (the ones that move with the rate) and anything waiting on them.
 */
export async function FounderHome({ workspace, role, nowMs }: HomeProps) {
  const [summary, approvals] = await Promise.all([
    workspaceApi.summary(workspace.id, "month"),
    canApprove(role) ? workspaceApi.approvals(workspace.id) : Promise.resolve(null),
  ]);
  if (!summary.ok) return <Problem result={summary} />;
  const s = summary.value;
  const dollars = await workspaceApi.payments(workspace.id, {
    currency: "USD",
    from: s.from,
    to: s.to,
    limit: 5,
  });

  const paid = paidInNaira(s.paid);
  const usdPaid = s.paid.find((l) => l.currency === "USD");
  const waiting = approvals?.ok === true ? approvals.value.items : [];

  return (
    <div className="hm">
      <header className="hm-hero">
        <p className="hm-eyebrow">
          {workspace.name} · {windowWords(s.from, s.to)}
        </p>
        <h1 className="hm-figure">
          <span className="mono hm-figure-num">{formatMinor(paid.minor, "NGN")}</span>
          <span className="hm-figure-words">paid this month</span>
        </h1>
        <p className="hm-lede">
          {s.paid.length === 0
            ? "Nothing has settled yet this month."
            : `${payments(count(s.paid))}: ${totals(s.paid)}.`}
          {usdPaid !== undefined &&
            usdPaid.nairaValue !== null &&
            " Dollar bills are counted at the price locked when each was approved."}
          {!paid.complete &&
            " One dollar payment has no locked price yet, so the naira figure is short."}
        </p>
        <StageBar
          parts={[
            { stage: "waiting", count: count(s.now.waiting), label: "Waiting for an answer" },
            { stage: "moving", count: count(s.now.moving), label: "On its way" },
            { stage: "attention", count: count(s.now.attention), label: "Needs a look" },
          ]}
        />
        {s.stopped > 0 && (
          <p className="hm-note">
            {payments(s.stopped)} stopped this month: declined, expired or blocked.
          </p>
        )}
      </header>

      <RunwayCard workspaceId={workspace.id} role={role} index={0} />

      {approvals !== null && (
        <Section title="Waiting for you" index={1}>
          {approvals.ok ? (
            waiting.length === 0 ? (
              <Quiet>Nothing is waiting for your answer.</Quiet>
            ) : (
              <ul className="hm-list">
                {waiting.slice(0, 5).map((a) => (
                  <ApprovalRow key={a.intentId} item={a} nowMs={nowMs} />
                ))}
              </ul>
            )
          ) : (
            <Quiet>{approvals.message}</Quiet>
          )}
        </Section>
      )}

      <Section
        title="Dollar bills this month"
        index={2}
        more={{ href: "/app/receipts", label: "Receipts" }}
      >
        {dollars.ok ? (
          dollars.value.items.length === 0 ? (
            <Quiet>No dollar payments this month.</Quiet>
          ) : (
            <ul className="hm-list">
              {dollars.value.items.map((p) => (
                <PaymentRow key={p.intentId} item={p} />
              ))}
            </ul>
          )
        ) : (
          <Quiet>{dollars.message}</Quiet>
        )}
      </Section>
    </div>
  );
}
