"use client";

import { useActionState, useId } from "react";
import { CheckIcon } from "../../_components/Icons";
import type { MandateVersion } from "../../_lib/member-api";
import { saveMandate, type MandateField, type MandateState, type MandateTyped } from "./actions";
import { minorToTyped, PERIOD_WORDS, type Period } from "./amounts";

const IDLE: MandateState = { kind: "idle" };

function fromVersion(m: MandateVersion): MandateTyped {
  return {
    purpose: m.purpose,
    period: m.period,
    budget: minorToTyped(m.budget.minor),
    singleCap: minorToTyped(m.singleCap.minor),
    approvalThreshold: minorToTyped(m.approvalThreshold.minor),
    maxRequestsPerHour: String(m.maxRequestsPerHour),
    allowNight: m.allowNight,
  };
}

/**
 * Owners only. Saving makes a new version; the old ones stay. The currency
 * can't change: each currency has its own rule set.
 */
export function MandateForm({ current }: { current: MandateVersion }) {
  const [state, action, pending] = useActionState(saveMandate, IDLE);
  // After a refusal the typed values come back; when someone else saved first,
  // the newest version's values replace them.
  const typed = state.kind === "failed" && !state.stale ? state.typed : fromVersion(current);
  const sign = current.budget.currency === "NGN" ? "₦" : "$";
  const uid = useId();
  const id = (n: string) => `${uid}-${n}`;
  const failed = state.kind === "failed" ? state : null;
  const wrong = (f: MandateField) => failed?.field === f;
  const described = (f: MandateField) => (wrong(f) ? id("error") : undefined);

  const money = (
    field: "budget" | "singleCap" | "approvalThreshold",
    label: string,
    hint: string,
  ) => (
    <div className="mg-field mg-field--grow">
      <label htmlFor={id(field)}>{label}</label>
      <div className="mg-money">
        <span aria-hidden="true">{sign}</span>
        <input
          id={id(field)}
          name={field}
          inputMode="decimal"
          autoComplete="off"
          defaultValue={typed[field]}
          className="mono"
          aria-invalid={wrong(field)}
          aria-describedby={described(field) ?? id(`${field}-hint`)}
        />
      </div>
      <p id={id(`${field}-hint`)} className="mg-hint muted">
        {hint}
      </p>
    </div>
  );

  return (
    <div className="mg-form-wrap">
      {state.kind === "saved" && (
        <div className="mg-saved" role="status">
          <span className="mg-saved-mark">
            <CheckIcon />
          </span>
          <div>
            <p>Saved as version {state.version}. The agent follows it from its next request.</p>
          </div>
        </div>
      )}
      <form
        key={`v${current.version}-${state.kind === "idle" ? 0 : state.seq}`}
        className="mg-form"
        action={action}
        noValidate
      >
        <input type="hidden" name="mandateId" value={current.id} />
        <input type="hidden" name="currency" value={current.budget.currency} />
        <div className="mg-field">
          <label htmlFor={id("purpose")}>What the agent is for</label>
          <input
            id={id("purpose")}
            name="purpose"
            autoComplete="off"
            maxLength={500}
            defaultValue={typed.purpose}
            aria-invalid={wrong("purpose")}
            aria-describedby={described("purpose")}
          />
        </div>
        <div className="mg-row">
          {money("budget", "Budget", "What it may spend in all.")}
          <div className="mg-field">
            <label htmlFor={id("period")}>Each</label>
            <select
              id={id("period")}
              name="period"
              defaultValue={typed.period}
              aria-invalid={wrong("period")}
              aria-describedby={described("period")}
            >
              {(Object.keys(PERIOD_WORDS) as Period[]).map((p) => (
                <option key={p} value={p}>
                  {PERIOD_WORDS[p].noun}
                </option>
              ))}
            </select>
          </div>
        </div>
        <div className="mg-row">
          {money("singleCap", "One payment, at most", "No single payment goes above this.")}
          {money(
            "approvalThreshold",
            "A person approves above",
            "0 sends every payment to a person.",
          )}
        </div>
        <div className="mg-row">
          <div className="mg-field">
            <label htmlFor={id("perHour")}>Requests an hour</label>
            <input
              id={id("perHour")}
              name="maxRequestsPerHour"
              inputMode="numeric"
              autoComplete="off"
              defaultValue={typed.maxRequestsPerHour}
              className="mono"
              aria-invalid={wrong("maxRequestsPerHour")}
              aria-describedby={described("maxRequestsPerHour")}
            />
          </div>
          <label className="rl-switch mg-field--grow">
            <input type="checkbox" name="allowNight" defaultChecked={typed.allowNight} />
            <span className="rl-switch-track" aria-hidden="true">
              <span className="rl-switch-thumb" />
            </span>
            <span>
              May pay at night without a person
              <span className="mg-hint muted rl-switch-hint">
                Between 22:00 and 06:00. The limits, first payments and bank changes are still
                checked.
              </span>
            </span>
          </label>
        </div>
        {failed !== null && (
          <p id={id("error")} className="form-error" role="alert">
            {failed.message}
            {failed.stale && " The page now shows the newest version."}
          </p>
        )}
        <div className="mg-actions">
          <button
            type="submit"
            className="button button--primary"
            disabled={pending}
            aria-busy={pending}
          >
            <span className="button-label">
              <span>{pending ? "Saving" : "Save a new version"}</span>
              <span aria-hidden="true">{pending ? "Saving" : "Save a new version"}</span>
            </span>
          </button>
        </div>
      </form>
    </div>
  );
}
