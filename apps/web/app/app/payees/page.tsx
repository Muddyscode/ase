import { redirect } from "next/navigation";
import { BankIcon } from "../../_components/Icons";
import { currentWorkspace, workspaceApi } from "../../_lib/member-api";
import { Problem } from "../_components/Problem";
import { PayeeForm } from "./PayeeForm";
import { PayeeList } from "./PayeeList";
import "../_components/manage.css";

export const metadata = { title: "Payees · àṣẹ" };

/**
 * Screen 59: who the agent may pay. Owners and payers manage payees
 * (ADR 0016, rule 5); everyone else sees why the page is not for them,
 * because asking the API would only be refused.
 */
export default async function PayeesPage() {
  const current = await currentWorkspace();
  if (current === null) redirect("/app");
  const { role, workspace } = current;

  if (role !== "owner" && role !== "payer") {
    return (
      <div className="mg">
        <h1 className="dash-title">Payees</h1>
        <div className="mg-empty">
          <BankIcon className="mg-empty-icon" />
          <p>Only owners and payers manage payees. Ask an owner if you need to.</p>
        </div>
      </div>
    );
  }

  const r = await workspaceApi.payees(workspace.id);
  if (!r.ok) return <Problem result={r} />;
  const items = r.value.items;

  return (
    <div className="mg">
      <header className="mg-head">
        <h1 className="dash-title">
          {items.length === 0
            ? "No payees yet."
            : `${items.length} ${items.length === 1 ? "payee" : "payees"}.`}
        </h1>
        <p className="lede muted">
          The people and companies the agent may send money to. Bank details are never edited: new
          details make a new payee, held before anyone can pay it.
        </p>
      </header>

      {items.length > 0 && <PayeeList items={items} nowMs={Date.now()} />}

      <section className="mg-panel" aria-labelledby="add-payee">
        <h2 id="add-payee" className="mg-panel-title">
          Add a payee
        </h2>
        <PayeeForm />
      </section>
    </div>
  );
}
