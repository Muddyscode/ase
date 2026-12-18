import type { Metadata } from "next";
import { consoleApi, isError, requireSession, settle } from "../../_lib/console-api";
import { monthCost, ngn, ngnInput } from "../../_lib/format";
import { changePlan } from "../actions";
import { ActionForm, ArmedButton } from "../ActionForm";
import { Problem } from "../Problem";

export const metadata: Metadata = { title: "Plans and fees" };

const NAMES = {
  household: { name: "Individual", note: "Household workspaces" },
  founder: { name: "Founder", note: "Founder workspaces" },
  business: { name: "Business", note: "Business workspaces" },
} as const;

/** The example month on each card: enough paid payments to show the fee add up. */
const EXAMPLE_PAID = 100;

/**
 * Console billing. The prices for each kind of workspace (ADR 0016 rules
 * 32 to 36): a monthly price plus a flat fee on each paid payment, never a
 * percentage. A change needs a reason, goes in the activity log and applies
 * from the next invoice. Invoices charge nothing until Bachs is confirmed
 * (rule 38), so the page says so.
 */
export default async function Plans() {
  const plans = settle(await consoleApi(await requireSession()).plans());
  return (
    <>
      <h1>Plans and fees</h1>
      <p className="muted">
        Live workspaces pay their plan&apos;s monthly price and a flat fee on each payment that was
        paid. Blocked, declined, expired and failed payments are free, and sandboxes are free.
      </p>
      <p className="callout">
        Invoices are made each month but charge nothing yet. Charging starts once Bachs is
        confirmed.
      </p>
      {isError(plans) ? (
        <Problem message={plans.error} />
      ) : (
        <div className="plans">
          {plans.items.map((p) => {
            const words = NAMES[p.audience];
            return (
              <section key={p.audience} className="plan" aria-labelledby={`plan-${p.audience}`}>
                <div className="plan-head">
                  <h2 id={`plan-${p.audience}`}>{words.name}</h2>
                  <span className="muted">{words.note}</span>
                </div>
                <div className="plan-price">
                  <span className="money">
                    {p.monthlyPrice.minor === "0" ? "Free" : ngn(p.monthlyPrice.minor)}
                  </span>
                  {p.monthlyPrice.minor !== "0" && <span className="muted"> a month</span>}
                </div>
                <p className="muted">
                  plus {ngn(p.perPaymentFee.minor)} a paid payment. With {EXAMPLE_PAID} paid
                  payments, a month comes to{" "}
                  <span className="money">
                    {ngn(monthCost(p.monthlyPrice.minor, p.perPaymentFee.minor, EXAMPLE_PAID))}
                  </span>
                  .
                </p>
                <details className="plan-edit">
                  <summary>Change prices</summary>
                  <ActionForm action={changePlan}>
                    <input type="hidden" name="audience" value={p.audience} />
                    <div className="pair">
                      <div>
                        <label htmlFor={`m-${p.audience}`}>Monthly price, naira</label>
                        <input
                          id={`m-${p.audience}`}
                          name="monthlyPrice"
                          type="text"
                          inputMode="decimal"
                          autoComplete="off"
                          defaultValue={ngnInput(p.monthlyPrice.minor)}
                        />
                      </div>
                      <div>
                        <label htmlFor={`f-${p.audience}`}>Fee per paid payment, naira</label>
                        <input
                          id={`f-${p.audience}`}
                          name="perPaymentFee"
                          type="text"
                          inputMode="decimal"
                          autoComplete="off"
                          defaultValue={ngnInput(p.perPaymentFee.minor)}
                        />
                      </div>
                    </div>
                    <label htmlFor={`r-${p.audience}`}>Why</label>
                    <input
                      id={`r-${p.audience}`}
                      name="reason"
                      type="text"
                      maxLength={500}
                      autoComplete="off"
                      placeholder="For the activity log"
                    />
                    <p className="muted small">
                      Applies from the next invoice. Invoices already made keep their price.
                    </p>
                    <ArmedButton name="step" value="save" armed="Press again to save">
                      Save prices
                    </ArmedButton>
                  </ActionForm>
                </details>
              </section>
            );
          })}
        </div>
      )}
    </>
  );
}
