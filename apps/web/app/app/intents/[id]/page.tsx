import Link from "next/link";
import { memberApi } from "../../../_lib/member-api";
import { formatAmount, formatWhen, statusWords, timeLeft } from "../../../_lib/wire";
import { DecisionPanel } from "../../_components/DecisionPanel";
import { Problem } from "../../_components/Problem";

export const metadata = { title: "Intent · àṣẹ" };

const RULE_OUTCOME: Record<string, string> = { pass: "Passed", review: "Held", block: "Blocked" };

/** Everything Àṣẹ knows about one intent: why it was held, who decided, what was paid. */
export default async function IntentPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const [result, receipt] = await Promise.all([memberApi.intent(id), memberApi.receipt(id)]);
  if (!result.ok) {
    if (result.status === 404) {
      return (
        <div className="empty">
          <p>No intent with that id in your workspace.</p>
          <Link href="/app">Back to the inbox</Link>
        </div>
      );
    }
    return <Problem result={result} />;
  }
  const { intent, agentName, decisions, failure, cards, attempts, settlements } = result.value;
  const amount = formatAmount(intent.amount);

  return (
    <article className="detail">
      <Link href="/app" className="back">
        Inbox
      </Link>
      <header className="detail-head">
        <p className="detail-status" data-status={intent.status}>
          {statusWords(intent.status)}
        </p>
        <h1>
          {amount} <span className="muted">to {intent.merchant ?? intent.rail}</span>
        </h1>
        <p className="muted">
          Asked by {agentName}, {formatWhen(intent.createdAt)}
        </p>
      </header>

      {intent.status === "awaiting_approval" && (
        <section className="detail-section">
          <p className="muted">{timeLeft(intent.createdAt, Date.now())} to decide.</p>
          <DecisionPanel intentId={intent.id} amount={amount} />
        </section>
      )}

      {failure !== null && (
        <section className="detail-section">
          <h2>Why it did not pay</h2>
          <p>{failure.message}</p>
        </section>
      )}

      <section className="detail-section">
        <h2>What the agent said</h2>
        <dl className="facts">
          <dt>Task</dt>
          <dd>{intent.task}</dd>
          <dt>Reason</dt>
          <dd>{intent.reason}</dd>
          {intent.fx !== null && (
            <>
              <dt>In naira</dt>
              <dd>
                {formatAmount(intent.fx.sell)}, quoted by {intent.fx.source}
                {intent.fx.lockedAt === null ? "" : `, locked ${formatWhen(intent.fx.lockedAt)}`}
              </dd>
            </>
          )}
        </dl>
      </section>

      <section className="detail-section">
        <h2>Decisions</h2>
        <ol className="decisions">
          {decisions.map((d, i) => (
            <li key={i}>
              <p>
                <strong>
                  {d.outcome === "approve"
                    ? "Approved"
                    : d.outcome === "block"
                      ? "Refused"
                      : "Held for a person"}
                </strong>{" "}
                by {d.decidedBy === "engine" ? "the rules" : "a person"}, {formatWhen(d.decidedAt)}
              </p>
              {d.reason !== null && <p className="quote">{d.reason}</p>}
              <ul className="checks">
                {d.checks.map((c) => (
                  <li key={c.rule} data-outcome={c.outcome}>
                    <span className="check-outcome">{RULE_OUTCOME[c.outcome] ?? c.outcome}</span>{" "}
                    {c.message}
                  </li>
                ))}
              </ul>
            </li>
          ))}
        </ol>
      </section>

      {(cards.length > 0 || attempts.length > 0 || settlements.length > 0) && (
        <section className="detail-section">
          <h2>Money</h2>
          <ul className="plain">
            {cards.map((c) => (
              <li key={`${c.issuer}-${c.last4}`}>
                Card ending {c.last4} from {c.issuer}, limit {formatAmount(c.limit)}, {c.status}
              </li>
            ))}
            {attempts.map((a) => (
              <li key={a.attemptNo}>
                Attempt {a.attemptNo} through {a.provider}: {a.status}, {formatWhen(a.at)}
              </li>
            ))}
            {settlements.map((s, i) => (
              <li key={`${s.kind}-${i}`}>
                {s.kind}: {formatAmount(s.amount)}
              </li>
            ))}
          </ul>
        </section>
      )}

      <section className="detail-section">
        <h2>Receipt</h2>
        {receipt.ok ? (
          <ol className="receipt-entries">
            {receipt.value.entries.map((e) => (
              <li key={e.seq}>
                <span className="mono">#{e.seq}</span> {e.kind}{" "}
                <span className="mono muted" title={e.hash}>
                  {e.hash.slice(0, 12)}
                </span>{" "}
                <span className="muted">signed by key {e.keyId}</span>
              </li>
            ))}
          </ol>
        ) : (
          <p className="muted">Sealed once the intent finishes. Nothing yet.</p>
        )}
        <p className="detail-links">
          <Link href={`/app/receipts/${intent.id}`}>Open the receipt</Link>
          {" · "}
          <Link href="/app/receipts">Check the whole chain</Link>
        </p>
      </section>
    </article>
  );
}
