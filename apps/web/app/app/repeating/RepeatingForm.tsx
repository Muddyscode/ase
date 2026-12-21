"use client";

import { useActionState, useId, useState } from "react";
import { CheckIcon } from "../../_components/Icons";
import {
  setUpRepeating,
  type RepeatField,
  type RepeatFormState,
  type RepeatTyped,
} from "./actions";
import { scheduleWords } from "./words";

const IDLE: RepeatFormState = { kind: "idle" };

export interface PayeeChoice {
  readonly id: string;
  readonly name: string;
  readonly last4: string;
}

function blank(firstDay: string): RepeatTyped {
  return {
    name: "",
    payeeId: "",
    amount: "",
    every: "month",
    startsOn: firstDay,
    ends: "never",
    endsOn: "",
    endsCount: "",
  };
}

const EVERY = [
  { value: "week", words: "Weekly" },
  { value: "month", words: "Monthly" },
  { value: "year", words: "Yearly" },
] as const;

/**
 * Setting one up (screen 31, rules 1 to 3). A transfer to a saved payee, in
 * naira. It is approved once here, by the same people and steps as a one-off
 * payment of the same size; after that each date pays without asking while
 * nothing changes.
 */
export function RepeatingForm({
  payees,
  firstDay,
}: {
  payees: readonly PayeeChoice[];
  /** Today in Lagos: the soonest a first payment can be. */
  firstDay: string;
}) {
  const [state, action, pending] = useActionState(setUpRepeating, IDLE);
  const typed = state.kind === "failed" ? state.typed : blank(firstDay);

  return (
    <div className="mg-form-wrap">
      {state.kind === "saved" && (
        <div className="mg-saved" role="status">
          <span className="mg-saved-mark">
            <CheckIcon />
          </span>
          <p>
            {state.approved
              ? `${state.name} is set up and approved. It pays on its dates from now on.`
              : `${state.name} is set up. It waits for an approver before its first payment.`}
          </p>
        </div>
      )}
      <form
        key={state.kind === "idle" ? 0 : state.seq}
        className="mg-form"
        action={action}
        noValidate
      >
        <Fields typed={typed} state={state} payees={payees} firstDay={firstDay} />
        <p className="mg-hint">
          You approve it once. After that each payment goes without asking, unless the amount, payee
          or dates change, or a payment would break a limit.
        </p>
        <div className="mg-actions">
          <button
            type="submit"
            className="button button--primary"
            disabled={pending}
            aria-busy={pending}
          >
            <span className="button-label">
              <span>{pending ? "Setting it up" : "Set it up"}</span>
              <span aria-hidden="true">{pending ? "Setting it up" : "Set it up"}</span>
            </span>
          </button>
        </div>
      </form>
    </div>
  );
}

function Fields({
  typed,
  state,
  payees,
  firstDay,
}: {
  typed: RepeatTyped;
  state: RepeatFormState;
  payees: readonly PayeeChoice[];
  firstDay: string;
}) {
  const [every, setEvery] = useState(typed.every);
  const [startsOn, setStartsOn] = useState(typed.startsOn);
  const [ends, setEnds] = useState(typed.ends);
  const uid = useId();
  const id = (n: string) => `${uid}-${n}`;
  const failed = state.kind === "failed" ? state : null;
  const wrong = (f: RepeatField) => failed?.field === f;
  const errorId = id("error");
  const described = (f: RepeatField) => (wrong(f) ? errorId : undefined);
  const validEvery = every === "week" || every === "month" || every === "year";

  return (
    <>
      <div className="mg-row">
        <div className="mg-field mg-field--grow">
          <label htmlFor={id("name")}>Name</label>
          <input
            id={id("name")}
            name="name"
            autoComplete="off"
            maxLength={60}
            defaultValue={typed.name}
            placeholder="Rent, school fees, salary"
            aria-invalid={wrong("name")}
            aria-describedby={described("name")}
            required
          />
        </div>
        <div className="mg-field">
          <label htmlFor={id("amount")}>Amount (₦)</label>
          <input
            id={id("amount")}
            name="amount"
            inputMode="decimal"
            autoComplete="off"
            defaultValue={typed.amount}
            placeholder="25,000"
            className="mono"
            aria-invalid={wrong("amount")}
            aria-describedby={described("amount")}
            required
          />
        </div>
      </div>

      <div className="mg-field">
        <label htmlFor={id("payee")}>Pays</label>
        <select
          id={id("payee")}
          name="payeeId"
          defaultValue={typed.payeeId}
          aria-invalid={wrong("payee")}
          aria-describedby={described("payee")}
          required
        >
          <option value="" disabled>
            Choose a payee
          </option>
          {payees.map((p) => (
            <option key={p.id} value={p.id}>
              {p.name} · •••• {p.last4}
            </option>
          ))}
        </select>
      </div>

      <fieldset className="mg-field rp-every">
        <legend>How often</legend>
        <div className="rp-segment" role="radiogroup">
          {EVERY.map((e) => (
            <label key={e.value} className={`rp-seg${every === e.value ? " is-on" : ""}`}>
              <input
                type="radio"
                name="every"
                value={e.value}
                checked={every === e.value}
                onChange={() => setEvery(e.value)}
              />
              {e.words}
            </label>
          ))}
        </div>
      </fieldset>

      <div className="mg-row">
        <div className="mg-field">
          <label htmlFor={id("startsOn")}>First payment</label>
          <input
            id={id("startsOn")}
            name="startsOn"
            type="date"
            min={firstDay}
            value={startsOn}
            onChange={(e) => setStartsOn(e.target.value)}
            aria-invalid={wrong("startsOn")}
            aria-describedby={described("startsOn")}
            required
          />
        </div>
        <div className="mg-field">
          <label htmlFor={id("ends")}>Ends</label>
          <select
            id={id("ends")}
            name="ends"
            value={ends}
            onChange={(e) => setEnds(e.target.value)}
            aria-invalid={wrong("ends")}
            aria-describedby={described("ends")}
          >
            <option value="never">When I stop it</option>
            <option value="on_date">On a date</option>
            <option value="after_count">After a number of payments</option>
          </select>
        </div>
        {ends === "on_date" && (
          <div className="mg-field mg-appear">
            <label htmlFor={id("endsOn")}>Last day</label>
            <input
              id={id("endsOn")}
              name="endsOn"
              type="date"
              min={startsOn}
              defaultValue={typed.endsOn}
              aria-invalid={wrong("ends")}
              aria-describedby={described("ends")}
            />
          </div>
        )}
        {ends === "after_count" && (
          <div className="mg-field mg-appear">
            <label htmlFor={id("endsCount")}>Payments</label>
            <input
              id={id("endsCount")}
              name="endsCount"
              inputMode="numeric"
              defaultValue={typed.endsCount}
              placeholder="12"
              className="mono"
              aria-invalid={wrong("ends")}
              aria-describedby={described("ends")}
            />
          </div>
        )}
      </div>

      {validEvery && /^\d{4}-\d{2}-\d{2}$/.test(startsOn) && (
        <p className="rp-preview" aria-live="polite">
          {scheduleWords({ every, startsOn })}, paid at 09:00 Lagos time.
        </p>
      )}

      {failed !== null && (
        <p id={errorId} className="form-error" role="alert">
          {failed.message}
        </p>
      )}
    </>
  );
}
