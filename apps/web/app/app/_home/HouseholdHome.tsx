import type { v1 } from "@ase/contracts";
import { workspaceApi } from "../../_lib/member-api";
import { Problem } from "../_components/Problem";
import { canApprove, canSeePayees, type HomeProps } from "./Home";
import { count, payments, stageOf, totals, windowWords } from "./format";
import { Quiet, Section, StageBar } from "./Parts";
import { byNext, isLive } from "../repeating/words";
import { RunwayCard } from "./RunwayCard";
import { ApprovalRow, PayeeRow, PaymentRow, RepeatingRow } from "./rows";

/**
 * Screen 48: a household's week. What needs an answer, what is on its way,
 * what went out, and the people it pays. Plain words, no ledger talk.
 */
export async function HouseholdHome({ workspace, role, nowMs }: HomeProps) {
  const [summary, repeating, approvals, recent, payees] = await Promise.all([
    workspaceApi.summary(workspace.id, "week"),
    // Rule 14: a household sees its repeating payments first. Not developers.
    role === "developer" ? Promise.resolve(null) : workspaceApi.repeating(workspace.id),
    canApprove(role) ? workspaceApi.approvals(workspace.id) : Promise.resolve(null),
    workspaceApi.payments(workspace.id, { limit: 20 }),
    canSeePayees(role) ? workspaceApi.payees(workspace.id) : Promise.resolve(null),
  ]);
  if (!summary.ok) return <Problem result={summary} />;
  const s = summary.value;
  const waiting = count(s.now.waiting);
  const moving = count(s.now.moving);
  const items = recent.ok ? recent.value.items : [];
  const onItsWay = items.filter((p) => stageOf(p.status) === "moving").slice(0, 5);
  const paidThisWeek = items
    .filter((p) => p.status === "settled" && p.createdAt.slice(0, 10) >= s.from)
    .slice(0, 5);

  const title =
    waiting > 0
      ? `${payments(waiting)} ${waiting === 1 ? "needs" : "need"} an answer this week.`
      : moving > 0
        ? `Nothing needs you. ${payments(moving)} on ${moving === 1 ? "its" : "their"} way.`
        : "Nothing needs you this week.";

  return (
    <div className="hm">
      <header className="hm-hero">
        <p className="hm-eyebrow">
          {workspace.name} · This week, {windowWords(s.from, s.to)}
        </p>
        <h1 className="hm-title">{title}</h1>
        <p className="hm-lede">
          {s.paid.length === 0
            ? "Nothing paid yet this week."
            : `Paid this week: ${totals(s.paid)}.`}
        </p>
        <StageBar
          parts={[
            { stage: "waiting", count: waiting, label: "Needs an answer" },
            { stage: "moving", count: moving, label: "On its way" },
            { stage: "attention", count: count(s.now.attention), label: "Needs a look" },
          ]}
        />
      </header>

      {repeating !== null && (
        <Section
          title="Repeating payments"
          index={0}
          more={{ href: "/app/repeating", label: "All repeating" }}
        >
          {repeating.ok ? (
            <RepeatingRows items={repeating.value.items} />
          ) : (
            <Quiet>{repeating.message}</Quiet>
          )}
        </Section>
      )}

      {approvals !== null && (
        <Section title="Waiting for you" index={1}>
          {approvals.ok ? (
            approvals.value.items.length === 0 ? (
              <Quiet>Nothing is waiting for your answer.</Quiet>
            ) : (
              <ul className="hm-list">
                {approvals.value.items.slice(0, 5).map((a) => (
                  <ApprovalRow key={a.intentId} item={a} nowMs={nowMs} />
                ))}
              </ul>
            )
          ) : (
            <Quiet>{approvals.message}</Quiet>
          )}
        </Section>
      )}

      <Section title="On its way" index={2}>
        {onItsWay.length === 0 ? (
          <Quiet>Nothing is on its way.</Quiet>
        ) : (
          <ul className="hm-list">
            {onItsWay.map((p) => (
              <PaymentRow key={p.intentId} item={p} />
            ))}
          </ul>
        )}
      </Section>

      <Section title="Paid this week" index={3} more={{ href: "/app/receipts", label: "Receipts" }}>
        {paidThisWeek.length === 0 ? (
          <Quiet>Nothing has been paid this week.</Quiet>
        ) : (
          <ul className="hm-list">
            {paidThisWeek.map((p) => (
              <PaymentRow key={p.intentId} item={p} />
            ))}
          </ul>
        )}
      </Section>

      {payees !== null && (
        <Section title="People I pay" index={4}>
          {payees.ok ? (
            payees.value.items.length === 0 ? (
              <Quiet>No one yet.</Quiet>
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
      <RunwayCard
        workspaceId={workspace.id}
        role={role}
        index={4}
        title="How long the money lasts"
      />
    </div>
  );
}

/** The live ones, soonest first; a quiet line until there are any. */
function RepeatingRows({ items }: { items: readonly v1.RepeatingItem[] }) {
  const live = items.filter(isLive).sort(byNext).slice(0, 5);
  if (live.length === 0) {
    return <Quiet>Nothing repeats yet. Rent, fees and salaries can pay on their own dates.</Quiet>;
  }
  return (
    <ul className="hm-list">
      {live.map((r) => (
        <RepeatingRow key={r.id} item={r} />
      ))}
    </ul>
  );
}
