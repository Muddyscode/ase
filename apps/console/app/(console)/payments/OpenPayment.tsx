"use client";

import { useActionState, useState } from "react";
import { useFormStatus } from "react-dom";
import { money } from "../../_lib/format";
import { openPayment, type Opened } from "../actions";

const START: Opened = { error: null, payment: null };

function OpenButton() {
  const { pending } = useFormStatus();
  return (
    <button type="submit" className="small" disabled={pending}>
      {pending ? "Opening" : "Open payment"}
    </button>
  );
}

/**
 * One payment's amount and payee, behind a reason. The reason is required
 * and goes in the activity log with the operator's name before anything
 * shows (Michael, 21 December). Closing hides it again; reopening logs
 * another look.
 */
export function OpenPayment({ id }: { id: string }) {
  const [state, run] = useActionState(openPayment, START);
  // The payment last closed: a new look needs a new reason, so closing
  // never hands back the old answer.
  const [closed, setClosed] = useState<Opened["payment"]>(null);
  const p = state.payment;

  if (p !== null && p !== closed) {
    return (
      <div className="opened" role="region" aria-label="Payment opened">
        <div className="opened-amount money">{money(p.amount.minor, p.amount.currency)}</div>
        <dl>
          {p.payee?.kind === "bank_account" && (
            <>
              <dt>Payee</dt>
              <dd>
                {p.payee.label} <span className="muted">({p.payee.verifiedName})</span>
              </dd>
              <dt>Account</dt>
              <dd className="mono">
                {p.payee.accountNumber} <span className="muted">bank {p.payee.bankCode}</span>
              </dd>
            </>
          )}
          {p.payee?.kind === "biller" && (
            <>
              <dt>Biller</dt>
              <dd>{p.payee.label}</dd>
              <dt>Reference</dt>
              <dd className="mono">{p.payee.customerRef}</dd>
            </>
          )}
          {p.payee === null && p.merchant !== null && (
            <>
              <dt>Merchant</dt>
              <dd>{p.merchant}</dd>
            </>
          )}
        </dl>
        <p className="small muted">Your reason is in the activity log.</p>
        <button type="button" className="small" onClick={() => setClosed(p)}>
          Close
        </button>
      </div>
    );
  }

  return (
    <details className="plan-edit open-pay">
      <summary>Open</summary>
      <form action={run}>
        <input type="hidden" name="id" value={id} />
        <label htmlFor={`why-${id}`}>Why do you need to see the amount and payee?</label>
        <input
          id={`why-${id}`}
          type="text"
          name="reason"
          required
          minLength={10}
          maxLength={500}
          autoComplete="off"
          placeholder="The customer asked why this payment failed"
        />
        <p className="small muted">This goes in the activity log with your name.</p>
        <OpenButton />
        {state.error !== null && (
          <p className="note error" role="alert">
            {state.error}
          </p>
        )}
      </form>
    </details>
  );
}
