"use client";

import { useActionState, useId } from "react";
import { CheckIcon } from "../../_components/Icons";
import { saveLadder, type LadderField, type LadderState, type LadderTyped } from "./actions";
import { minorToTyped, zonesWith } from "./amounts";

const IDLE: LadderState = { kind: "idle" };

/** Owners only. The night window is fixed (rule 13), so only its time zone changes. */
export function LadderForm({
  singleApproverMax,
  timezone,
  bankChangeHoldHours,
}: {
  singleApproverMax: string;
  timezone: string;
  bankChangeHoldHours: number;
}) {
  const [state, action, pending] = useActionState(saveLadder, IDLE);
  const typed: LadderTyped =
    state.kind === "failed"
      ? state.typed
      : {
          singleApproverMax: minorToTyped(singleApproverMax),
          timezone,
          bankChangeHoldHours: String(bankChangeHoldHours),
        };
  const uid = useId();
  const id = (n: string) => `${uid}-${n}`;
  const failed = state.kind === "failed" ? state : null;
  const wrong = (f: LadderField) => failed?.field === f;
  const described = (f: LadderField) => (wrong(f) ? id("error") : undefined);

  return (
    <div className="mg-form-wrap">
      {state.kind === "saved" && (
        <div className="mg-saved" role="status">
          <span className="mg-saved-mark">
            <CheckIcon />
          </span>
          <div>
            <p>Saved as version {state.version}. It applies to payments from now on.</p>
          </div>
        </div>
      )}
      <form
        key={state.kind === "idle" ? 0 : state.seq}
        className="mg-form"
        action={action}
        noValidate
      >
        <div className="mg-field">
          <label htmlFor={id("max")}>One approver decides up to</label>
          <div className="mg-money">
            <span aria-hidden="true">₦</span>
            <input
              id={id("max")}
              name="singleApproverMax"
              inputMode="decimal"
              autoComplete="off"
              defaultValue={typed.singleApproverMax}
              placeholder="5,000,000"
              className="mono"
              aria-invalid={wrong("singleApproverMax")}
              aria-describedby={described("singleApproverMax") ?? id("max-hint")}
            />
          </div>
          <p id={id("max-hint")} className="mg-hint muted">
            Above this, the owner approves and a second person confirms.
          </p>
        </div>
        <div className="mg-row">
          <div className="mg-field mg-field--grow">
            <label htmlFor={id("zone")}>Night is 22:00 to 06:00 in</label>
            <select
              id={id("zone")}
              name="timezone"
              defaultValue={typed.timezone}
              aria-invalid={wrong("timezone")}
              aria-describedby={described("timezone")}
            >
              {zonesWith(typed.timezone).map((z) => (
                <option key={z} value={z}>
                  {z.replace(/_/g, " ")}
                </option>
              ))}
            </select>
          </div>
          <div className="mg-field">
            <label htmlFor={id("hold")}>Hold new bank details for</label>
            <div className="mg-money mg-money--after">
              <input
                id={id("hold")}
                name="bankChangeHoldHours"
                inputMode="numeric"
                autoComplete="off"
                defaultValue={typed.bankChangeHoldHours}
                className="mono"
                aria-invalid={wrong("bankChangeHoldHours")}
                aria-describedby={described("bankChangeHoldHours")}
              />
              <span aria-hidden="true">hours</span>
            </div>
          </div>
        </div>
        {failed !== null && (
          <p id={id("error")} className="form-error" role="alert">
            {failed.message}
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
              <span>{pending ? "Saving" : "Save the ladder"}</span>
              <span aria-hidden="true">{pending ? "Saving" : "Save the ladder"}</span>
            </span>
          </button>
        </div>
      </form>
    </div>
  );
}
