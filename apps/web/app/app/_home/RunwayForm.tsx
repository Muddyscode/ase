"use client";

import { useActionState, useEffect, useId, useRef, useState } from "react";
import { CheckIcon, PlusIcon } from "../../_components/Icons";
import { saveBalance, type BalanceFormState } from "./balance-actions";

const IDLE: BalanceFormState = { kind: "idle" };

/**
 * Typing the balance. Closed behind one button once a figure exists, so the
 * home stays calm; open from the start when there is none. A save closes it
 * and shows a tick that draws itself in.
 */
export function RunwayForm({ first }: { first: boolean }) {
  const [state, action, pending] = useActionState(saveBalance, IDLE);
  const [open, setOpen] = useState(first);
  const amountRef = useRef<HTMLInputElement>(null);
  const id = useId();

  useEffect(() => {
    if (state.kind === "saved") setOpen(false);
    if (state.kind === "failed") amountRef.current?.focus();
  }, [state]);

  const typed = state.kind === "failed" ? state.typed : { currency: "NGN", amount: "" };
  const errorId = `${id}-error`;

  return (
    <div className="hm-runway-form">
      {state.kind === "saved" && !open && (
        <p className="hm-runway-saved" role="status">
          <span className="hm-runway-saved-mark">
            <CheckIcon />
          </span>
          Balance saved. Runway above is worked out from it.
        </p>
      )}
      {open ? (
        <form
          key={state.kind === "idle" ? 0 : state.seq}
          className="hm-runway-fields"
          action={action}
          noValidate
        >
          <div className="hm-runway-row">
            <label className="hm-runway-field">
              <span>Currency</span>
              <select name="currency" defaultValue={typed.currency}>
                <option value="NGN">Naira</option>
                <option value="USD">Dollars</option>
              </select>
            </label>
            <label className="hm-runway-field hm-runway-field--grow">
              <span>Balance in the bank</span>
              <input
                ref={amountRef}
                name="amount"
                className="mono"
                inputMode="decimal"
                autoComplete="off"
                placeholder="1,500,000.00"
                defaultValue={typed.amount}
                aria-invalid={state.kind === "failed"}
                aria-describedby={state.kind === "failed" ? errorId : undefined}
              />
            </label>
          </div>
          {state.kind === "failed" && (
            <p id={errorId} className="form-error" role="alert">
              {state.message}
            </p>
          )}
          <p className="hm-runway-hint">
            Only people who see the money can see this figure. Each one is kept with who typed it
            and when.
          </p>
          <div className="hm-runway-actions">
            <button
              type="submit"
              className="button button--primary"
              disabled={pending}
              aria-busy={pending}
            >
              <span className="button-label">
                <span>{pending ? "Saving" : "Save balance"}</span>
                <span aria-hidden="true">{pending ? "Saving" : "Save balance"}</span>
              </span>
            </button>
            {!first && (
              <button
                type="button"
                className="link-button"
                onClick={() => setOpen(false)}
                disabled={pending}
              >
                Cancel
              </button>
            )}
          </div>
        </form>
      ) : (
        <button type="button" className="hm-runway-open" onClick={() => setOpen(true)}>
          <PlusIcon className="hm-runway-open-icon" />
          Type a new balance
        </button>
      )}
    </div>
  );
}
