import { redirect } from "next/navigation";
import { RepeatIcon } from "../../_components/Icons";
import { accountApi, currentWorkspace, workspaceApi } from "../../_lib/member-api";
import { Problem } from "../_components/Problem";
import { RepeatingForm, type PayeeChoice } from "./RepeatingForm";
import { RepeatingList } from "./RepeatingList";
import { byNext, lagosToday } from "./words";
import "../_components/manage.css";
import "./repeating.css";

export const metadata = { title: "Repeating payments · àṣẹ" };

/**
 * Screen 31: payments that repeat, like rent or school fees. Everyone but
 * developers reads them (rule 14); the owner sets them up (rule 12); the owner
 * or a trusted approver answers, pauses, resumes and stops them (rule 11).
 */
export default async function RepeatingPage() {
  const current = await currentWorkspace();
  if (current === null) redirect("/app");
  const { role, workspace } = current;

  if (role === "developer") {
    return (
      <div className="mg">
        <h1 className="dash-title">Repeating payments</h1>
        <div className="mg-empty">
          <RepeatIcon className="mg-empty-icon" />
          <p>Repeating payments are for the people who look after the money, not developers.</p>
        </div>
      </div>
    );
  }

  const owner = role === "owner";
  const [account, list, payees] = await Promise.all([
    accountApi.get(),
    workspaceApi.repeating(workspace.id),
    owner ? workspaceApi.payees(workspace.id) : Promise.resolve(null),
  ]);
  if (!list.ok) return <Problem result={list} />;
  if (!account.ok) return <Problem result={account} />;
  const items = [...list.value.items].sort(byNext);
  const nowMs = Date.now();
  const choices: PayeeChoice[] =
    payees?.ok === true
      ? payees.value.items
          .filter((p) => p.holdUntil === null || Date.parse(p.holdUntil) <= nowMs)
          .map((p) => ({
            id: p.id,
            name: p.name,
            last4: p.accountLast4,
            // Changed bank details always wait, so only a new payee can be confirmed.
            waiting:
              p.replaces === null && Date.parse(p.activeFrom) > nowMs
                ? { bankName: p.verifiedName, until: p.activeFrom }
                : null,
          }))
      : [];

  return (
    <div className="mg">
      <header className="mg-head">
        <h1 className="dash-title">
          {items.length === 0
            ? "No repeating payments yet."
            : `${items.length} repeating ${items.length === 1 ? "payment" : "payments"}.`}
        </h1>
        <p className="lede muted">
          Rent, fees and salaries that go out on their own dates. Each one is approved once, runs
          inside your limits, and tells you the day before it pays.
        </p>
      </header>

      {items.length > 0 && (
        <RepeatingList items={items} userId={account.value.userId} role={role} />
      )}

      {owner && (
        <section className="mg-panel" aria-labelledby="set-up-repeating">
          <h2 id="set-up-repeating" className="mg-panel-title">
            Set one up
          </h2>
          {choices.length === 0 ? (
            <p className="muted">
              Add the person or company you pay on <a href="/app/payees">Payees</a> first. Each
              repeating payment goes to a saved payee.
            </p>
          ) : (
            <RepeatingForm payees={choices} firstDay={lagosToday(nowMs)} />
          )}
        </section>
      )}
      {!owner && <p className="muted rp-foot">Only the owner sets up a repeating payment.</p>}
    </div>
  );
}
