import Link from "next/link";
import { redirect } from "next/navigation";
import type { v1 } from "@ase/contracts";
import { InvoiceIcon } from "../../_components/Icons";
import { currentWorkspace, workspaceApi } from "../../_lib/member-api";
import { formatAmount, formatWhen } from "../../_lib/wire";
import { Problem } from "../_components/Problem";
import { PrintInvoice } from "./PrintInvoice";
import { AUDIENCE_WORDS, monthName } from "../settings/words";
import "../_components/manage.css";
import "../settings/settings.css";

export const metadata = { title: "Plan and invoices · àṣẹ" };

const STATUS: Record<v1.InvoiceItem["status"], { readonly words: string; readonly chip: string }> =
  {
    draft: { words: "This month so far", chip: "mg-chip--wait" },
    issued: { words: "To pay", chip: "mg-chip--wait" },
    paid: { words: "Paid", chip: "mg-chip--paid" },
    void: { words: "Cancelled", chip: "mg-chip--blocked" },
  };

/**
 * Screen 51: the plan for who this workspace is for, and its monthly
 * invoices. Owners and finance viewers only (rule 5). Nothing here takes
 * a payment: invoices can't be paid in the app until the billing provider
 * is checked (rule 38).
 */
export default async function BillingPage() {
  const current = await currentWorkspace();
  if (current === null) redirect("/app");
  const { workspace, role } = current;

  if (role !== "owner" && role !== "finance_viewer") {
    return (
      <div className="mg st">
        <header className="mg-head">
          <h1 className="dash-title">Plan and invoices</h1>
          <p className="lede muted">Owners and finance viewers see the plan and invoices.</p>
        </header>
      </div>
    );
  }

  const [plan, invoices] = await Promise.all([
    workspaceApi.plan(workspace.id),
    workspaceApi.invoices(workspace.id),
  ]);

  return (
    <div className="mg st">
      <header className="mg-head">
        <h1 className="dash-title">Plan and invoices</h1>
        <p className="lede muted">
          One price a month, and a small fee for each payment that goes through. Nothing else.
        </p>
      </header>

      <section className="mg-section" aria-labelledby="plan">
        <h2 id="plan" className="mg-panel-title">
          Your plan
        </h2>
        {plan.ok ? (
          <PlanCard plan={plan.value} />
        ) : plan.status === 409 ? (
          <p className="muted">
            Choose who the workspace is for in <Link href="/app/settings">Settings</Link> first; the
            plan follows from it.
          </p>
        ) : (
          <Problem result={plan} />
        )}
      </section>

      <section className="mg-section" aria-labelledby="invoices">
        <h2 id="invoices" className="mg-panel-title">
          Invoices
        </h2>
        {invoices.ok ? (
          <Invoices items={invoices.value.items} workspaceName={workspace.name} />
        ) : (
          <p className="form-error" role="alert">
            {invoices.message}
          </p>
        )}
        <p className="mg-hint muted">
          You can&apos;t pay an invoice in the app yet. Until you can, invoices are settled outside
          àṣẹ.
        </p>
      </section>
    </div>
  );
}

function PlanCard({ plan }: { plan: v1.PlanResponse }) {
  const free = plan.monthlyPrice.minor === "0";
  return (
    <div className="st-plan">
      <p className="st-plan-name">{AUDIENCE_WORDS[plan.audience].name}</p>
      <dl className="st-plan-figures">
        <div>
          <dt>Each month</dt>
          <dd className="mono">{free ? "Free" : formatAmount(plan.monthlyPrice)}</dd>
        </div>
        <div>
          <dt>Each payment that goes through</dt>
          <dd className="mono">
            {plan.perPaymentFee.minor === "0" ? "No fee" : formatAmount(plan.perPaymentFee)}
          </dd>
        </div>
      </dl>
      <p className="mg-hint muted">
        Failed, blocked and refused payments cost nothing. The plan follows who the workspace is
        for.
      </p>
    </div>
  );
}

function Invoices({
  items,
  workspaceName,
}: {
  items: readonly v1.InvoiceItem[];
  workspaceName: string;
}) {
  if (items.length === 0) {
    return (
      <div className="mg-empty">
        <span className="mg-empty-icon">
          <InvoiceIcon />
        </span>
        <p>No invoices yet.</p>
        <p className="muted">The first one comes at the end of your first month.</p>
      </div>
    );
  }
  return (
    <ul className="mg-list st-invoices" aria-label="Invoices, newest first">
      {items.map((inv, i) => {
        const s = STATUS[inv.status];
        return (
          <li key={inv.id} style={{ "--i": i } as React.CSSProperties}>
            <details className="mg-card st-invoice">
              <summary>
                <span className="mg-avatar">
                  <InvoiceIcon />
                </span>
                <span className="mg-card-words">
                  <span className="mg-card-title">
                    {monthName(inv.period)}
                    <span className={`mg-chip ${s.chip}`}>
                      <span className="mg-chip-dot" aria-hidden="true" />
                      {s.words}
                    </span>
                  </span>
                  <span className="muted">
                    {inv.settledPayments === 1
                      ? "1 payment went through"
                      : `${inv.settledPayments} payments went through`}
                  </span>
                </span>
                <span className="st-invoice-total mono">{formatAmount(inv.total)}</span>
              </summary>
              <p className="st-print-head">
                àṣẹ invoice · {workspaceName} · {monthName(inv.period)}
              </p>
              <dl className="st-lines">
                <div>
                  <dt>{AUDIENCE_WORDS[inv.audience].name}, the month</dt>
                  <dd className="mono">{formatAmount(inv.monthlyPrice)}</dd>
                </div>
                <div>
                  <dt>
                    {inv.settledPayments} × {formatAmount(inv.perPaymentFee)}
                  </dt>
                  <dd className="mono">{formatAmount(inv.fees)}</dd>
                </div>
                <div className="st-lines-total">
                  <dt>Total</dt>
                  <dd className="mono">{formatAmount(inv.total)}</dd>
                </div>
              </dl>
              <p className="mg-hint muted">
                {inv.paidAt !== null
                  ? `Paid ${formatWhen(inv.paidAt)}.`
                  : inv.issuedAt !== null
                    ? `Sent ${formatWhen(inv.issuedAt)}.`
                    : "Still adding up; it's sent when the month ends."}
              </p>
              <PrintInvoice month={monthName(inv.period)} />
            </details>
          </li>
        );
      })}
    </ul>
  );
}
