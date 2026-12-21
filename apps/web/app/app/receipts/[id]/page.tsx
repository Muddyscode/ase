import Link from "next/link";
import { CheckIcon, CloseIcon } from "../../../_components/Icons";
import { Seal } from "../../../_components/Seal";
import { currentWorkspace, workspaceApi } from "../../../_lib/member-api";
import { formatAmount, statusWords } from "../../../_lib/wire";
import { Problem } from "../../_components/Problem";
import { PrintReceipt } from "./PrintReceipt";
import {
  eightChecks,
  paidAt,
  railWords,
  receiptNumber,
  receiptTime,
  shortHash,
  type CheckState,
} from "./receipt";
import { VerifySeal } from "./VerifySeal";
import "./receipt.css";

export const metadata = { title: "Receipt · àṣẹ" };

const STATE_WORDS: Record<CheckState, string> = {
  pass: "Passed",
  review: "Went to a person",
  block: "Blocked",
  missing: "Not recorded",
};

function Mark({ state }: { state: CheckState }) {
  if (state === "pass") return <CheckIcon className="rc-check-icon" />;
  if (state === "block") return <CloseIcon className="rc-check-icon" />;
  return <span className="rc-check-dot" aria-hidden="true" />;
}

/** Screen 24: one payment's receipt, with its eight checks and its seal. */
export default async function ReceiptPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const here = await currentWorkspace();
  if (here === null) {
    return (
      <div className="empty">
        <p>Sign in to a workspace to read receipts.</p>
      </div>
    );
  }
  const { workspace, role } = here;
  if (role === "developer") {
    return (
      <div className="empty">
        <p>Receipts are for the people who look after the money, not developers.</p>
        <Link href="/app">Back home</Link>
      </div>
    );
  }

  const [result, members, payees] = await Promise.all([
    workspaceApi.payment(workspace.id, id),
    workspaceApi.members(workspace.id),
    workspaceApi.payees(workspace.id),
  ]);
  if (!result.ok) {
    if (result.status === 404) {
      return (
        <div className="empty">
          <p>No payment with that id in this workspace.</p>
          <Link href="/app/receipts">Back to receipts</Link>
        </div>
      );
    }
    return <Problem result={result} />;
  }

  const detail = result.value;
  const { payment, intent, receipt } = detail;
  const nameOf = new Map(
    (members.ok ? members.value.items : []).map((m) => [m.userId, m.name ?? "A member"]),
  );
  const payee =
    payment.merchant ??
    (payees.ok ? payees.value.items.find((p) => p.id === payment.payeeId)?.name : undefined) ??
    (payment.rail === "transfer" ? "A saved payee" : "A biller");
  const approvals = payment.answers.filter((a) => a.answer === "approve");
  const lastAttempt = detail.attempts.at(-1);
  const paid = paidAt(detail);
  const checks = eightChecks(detail);
  const number = receipt === null ? null : receiptNumber(receipt.seq, payment.createdAt);
  const previous =
    receipt === null || BigInt(receipt.seq) <= 1n ? null : (BigInt(receipt.seq) - 1n).toString();

  return (
    <article className="rc">
      <Link href={`/app/intents/${payment.intentId}`} className="back">
        The payment
      </Link>

      <section className="rc-card" data-receipt aria-labelledby="rc-title">
        <header className="rc-head">
          <Seal closed={receipt !== null} className="rc-stamp" />
          <div>
            <p className="rc-brand">Àṣẹ receipt</p>
            <p className="rc-number mono" id="rc-title">
              {number ?? "Not sealed yet"}
            </p>
          </div>
          <p className="rc-status" data-status={payment.status}>
            {statusWords(payment.status)}
          </p>
        </header>

        <div className="rc-amount">
          <p className="rc-payee">{payee}</p>
          <p className="rc-figure">{formatAmount(payment.amount)}</p>
          {payment.nairaValue !== null && payment.amount.currency !== "NGN" && (
            <p className="muted">
              {formatAmount(payment.nairaValue)} in naira
              {payment.priceLocked ? "" : ", at the newest quote"}
            </p>
          )}
        </div>

        <dl className="rc-rows">
          <dt>Paid by</dt>
          <dd>{workspace.name}</dd>
          <dt>For</dt>
          <dd>{payment.task}</dd>
          <dt>Approved by</dt>
          <dd>
            {approvals.length === 0
              ? "The rules, within the agent's limits"
              : approvals.map((a) => (
                  <span key={`${a.userId}-${a.step}`} className="rc-approver">
                    {a.name ?? nameOf.get(a.userId) ?? "A member"},{" "}
                    <span className="muted">{receiptTime(a.at)}</span>
                  </span>
                ))}
          </dd>
          <dt>Prepared by</dt>
          <dd>
            {payment.preparedBy === null
              ? payment.agentName
              : (nameOf.get(payment.preparedBy) ?? "A member")}
          </dd>
          <dt>Rail</dt>
          <dd>{railWords(intent.rail, lastAttempt?.provider ?? null, workspace.mode)}</dd>
          <dt>{paid === null ? "Asked" : "Paid"}</dt>
          <dd>{receiptTime(paid ?? payment.createdAt)}</dd>
        </dl>

        <section className="rc-checks" aria-labelledby="rc-checks-title">
          <h2 id="rc-checks-title">Eight checks</h2>
          <ul>
            {checks.map((c, i) => (
              <li
                key={c.rule}
                data-state={c.state}
                style={{ "--i": i } as React.CSSProperties}
                title={c.message ?? undefined}
              >
                <Mark state={c.state} />
                <span>{c.label}</span>
                <span className="sh-hidden">: {STATE_WORDS[c.state]}</span>
              </li>
            ))}
          </ul>
        </section>

        <footer className="rc-seal mono">
          {receipt === null ? (
            <span>Sealed once the payment finishes.</span>
          ) : (
            <span title={receipt.head}>
              seal {shortHash(receipt.head)}
              {previous === null ? " · first in the chain" : ` · chained to entry ${previous}`}
              {receipt.entries > 1 ? ` · ${receipt.entries - 1} later note` : ""}
              {receipt.entries > 2 ? "s" : ""}
            </span>
          )}
        </footer>

        <div className="rc-actions">
          <PrintReceipt />
          {receipt !== null && <VerifySeal intentId={payment.intentId} />}
        </div>
      </section>
    </article>
  );
}
