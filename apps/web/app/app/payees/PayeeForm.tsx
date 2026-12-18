"use client";

import { useActionState, useEffect, useId, useState } from "react";
import { CheckIcon } from "../../_components/Icons";
import { addPayee, changePayee, type PayeeFormState, type PayeeTyped } from "./actions";
import { BANKS, OTHER_BANK } from "./banks";

const IDLE: PayeeFormState = { kind: "idle" };

type Payee = { readonly id: string; readonly name: string; readonly bankCode: string };

function startingValues(payee: Payee | undefined): PayeeTyped {
  if (payee === undefined) return { name: "", bank: "", otherBank: "", accountNumber: "" };
  const listed = BANKS.some((b) => b.code === payee.bankCode);
  return {
    name: payee.name,
    bank: listed ? payee.bankCode : OTHER_BANK,
    otherBank: listed ? "" : payee.bankCode,
    accountNumber: "",
  };
}

/**
 * Adding a payee, or giving one new bank details. The bank's name check runs
 * on the server before anything is saved, and the answer reads back the name
 * the bank holds, so a wrong account shows before any money moves.
 */
export function PayeeForm({
  payee,
  onCancel,
  onChanged,
}: {
  payee?: Payee;
  onCancel?: () => void;
  /** New details replace the payee in the list, so the list says what happened. */
  onChanged?: (saved: SavedPayee) => void;
}) {
  const changing = payee !== undefined;
  const [state, action, pending] = useActionState(changing ? changePayee : addPayee, IDLE);

  useEffect(() => {
    if (changing && state.kind === "saved") onChanged?.(state);
  }, [changing, state, onChanged]);
  // After a refusal the form comes back with what was typed; after a save, empty.
  const typed = state.kind === "failed" ? state.typed : startingValues(payee);

  return (
    <div className="mg-form-wrap">
      {state.kind === "saved" && <Saved state={state} changing={false} />}
      <form
        // A new key per answer remounts the fields with the values above.
        key={state.kind === "idle" ? 0 : state.seq}
        className="mg-form"
        action={action}
        noValidate
      >
        {payee !== undefined && <input type="hidden" name="payeeId" value={payee.id} />}
        <Fields typed={typed} state={state} changing={changing} />
        <p className="mg-hint muted">
          {changing
            ? "New details become a new payee. It's held before anyone can pay it, in case the change was not real."
            : "We ask the bank whose account this is before saving. A new payee cools off before the agent can pay it."}
        </p>
        <div className="mg-actions">
          <button
            type="submit"
            className="button button--primary"
            disabled={pending}
            aria-busy={pending}
          >
            <span className="button-label">
              <span>
                {pending ? "Asking the bank" : changing ? "Save new details" : "Add payee"}
              </span>
              <span aria-hidden="true">
                {pending ? "Asking the bank" : changing ? "Save new details" : "Add payee"}
              </span>
            </span>
          </button>
          {onCancel !== undefined && (
            <button type="button" className="link-button" onClick={onCancel} disabled={pending}>
              Cancel
            </button>
          )}
        </div>
      </form>
    </div>
  );
}

function Fields({
  typed,
  state,
  changing,
}: {
  typed: PayeeTyped;
  state: PayeeFormState;
  changing: boolean;
}) {
  const [bank, setBank] = useState(typed.bank);
  const uid = useId();
  const id = (n: string) => `${uid}-${n}`;
  const failed = state.kind === "failed" ? state : null;
  const wrong = (f: "name" | "bank" | "accountNumber") => failed?.field === f;
  const errorId = id("error");
  const described = (f: "name" | "bank" | "accountNumber") => (wrong(f) ? errorId : undefined);

  return (
    <>
      <div className="mg-field">
        <label htmlFor={id("name")}>Name</label>
        <input
          id={id("name")}
          name="name"
          autoComplete="off"
          maxLength={100}
          defaultValue={typed.name}
          placeholder="Who you pay, as you call them"
          aria-invalid={wrong("name")}
          aria-describedby={described("name")}
          required
        />
      </div>
      <div className="mg-row">
        <div className="mg-field">
          <label htmlFor={id("bank")}>Bank</label>
          <select
            id={id("bank")}
            name="bank"
            value={bank}
            onChange={(e) => setBank(e.target.value)}
            aria-invalid={wrong("bank")}
            aria-describedby={described("bank")}
            required
          >
            <option value="" disabled>
              Choose a bank
            </option>
            {BANKS.map((b) => (
              <option key={b.code} value={b.code}>
                {b.name}
              </option>
            ))}
            <option value={OTHER_BANK}>Other bank: type its code</option>
          </select>
        </div>
        {bank === OTHER_BANK && (
          <div className="mg-field mg-field--grow mg-appear">
            <label htmlFor={id("other")}>Bank code</label>
            <input
              id={id("other")}
              name="otherBank"
              inputMode="numeric"
              autoComplete="off"
              maxLength={6}
              defaultValue={typed.otherBank}
              placeholder="3 to 6 digits"
              className="mono"
              aria-invalid={wrong("bank")}
              aria-describedby={described("bank")}
            />
          </div>
        )}
      </div>
      <div className="mg-field">
        <label htmlFor={id("account")}>{changing ? "New account number" : "Account number"}</label>
        <input
          id={id("account")}
          name="accountNumber"
          inputMode="numeric"
          autoComplete="off"
          maxLength={13}
          defaultValue={typed.accountNumber}
          placeholder="10 digits"
          className="mono"
          aria-invalid={wrong("accountNumber")}
          aria-describedby={described("accountNumber")}
          required
        />
      </div>
      {failed !== null && (
        <p id={errorId} className="form-error" role="alert">
          {failed.message}
        </p>
      )}
    </>
  );
}

export type SavedPayee = Extract<PayeeFormState, { kind: "saved" }>;

export function Saved({
  state,
  changing,
  onDone,
}: {
  state: SavedPayee;
  changing: boolean;
  onDone?: (() => void) | undefined;
}) {
  return (
    <div className="mg-saved" role="status">
      <span className="mg-saved-mark">
        <CheckIcon />
      </span>
      <div>
        <p>
          {changing ? `New details saved for ${state.name}.` : `${state.name} added.`} The bank says
          the account belongs to <strong>{state.verifiedName}</strong>.
        </p>
        <p className="muted">If that is not who you meant to pay, tell an owner straight away.</p>
        {onDone !== undefined && (
          <button type="button" className="link-button" onClick={onDone}>
            Close
          </button>
        )}
      </div>
    </div>
  );
}
