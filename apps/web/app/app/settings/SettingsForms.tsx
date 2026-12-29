"use client";

import { useActionState, useId } from "react";
import type { v1 } from "@ase/contracts";
import { CheckIcon } from "../../_components/Icons";
import { chooseAudience, refillSandbox, renameWorkspace, type SettingState } from "./actions";
import { AUDIENCE_ORDER, AUDIENCE_WORDS } from "./words";

const IDLE: SettingState = { kind: "idle" };

function Saved({ state }: { state: SettingState }) {
  if (state.kind !== "saved") return null;
  return (
    <div className="mg-saved" role="status">
      <span className="mg-saved-mark">
        <CheckIcon />
      </span>
      <div>
        <p>{state.words}</p>
      </div>
    </div>
  );
}

function Submit({
  pending,
  label,
  busy = "Saving",
}: {
  pending: boolean;
  label: string;
  busy?: string;
}) {
  const words = pending ? busy : label;
  return (
    <button type="submit" className="button button--primary" disabled={pending} aria-busy={pending}>
      <span className="button-label">
        <span>{words}</span>
        <span aria-hidden="true">{words}</span>
      </span>
    </button>
  );
}

/** Owners only. The name shows in the app bar and on invitations. */
export function NameForm({ name }: { name: string }) {
  const [state, action, pending] = useActionState(renameWorkspace, IDLE);
  const uid = useId();
  const failed = state.kind === "failed" ? state : null;
  return (
    <div className="mg-form-wrap">
      <Saved state={state} />
      <form
        key={state.kind === "idle" ? 0 : state.seq}
        className="mg-form"
        action={action}
        noValidate
      >
        <div className="mg-field">
          <label htmlFor={`${uid}-name`}>Workspace name</label>
          <input
            id={`${uid}-name`}
            name="name"
            autoComplete="organization"
            maxLength={80}
            defaultValue={failed?.typed ?? name}
            aria-invalid={failed !== null}
            aria-describedby={failed !== null ? `${uid}-error` : `${uid}-hint`}
          />
          <p id={`${uid}-hint`} className="mg-hint muted">
            Everyone in the workspace sees it, and so does anyone you invite.
          </p>
        </div>
        {failed !== null && (
          <p id={`${uid}-error`} className="form-error" role="alert">
            {failed.message}
          </p>
        )}
        <div className="mg-actions">
          <Submit pending={pending} label="Save the name" />
        </div>
      </form>
    </div>
  );
}

/** Owners only, until the first live payment settles (rule 3). */
export function AudienceForm({ audience }: { audience: v1.Audience | null }) {
  const [state, action, pending] = useActionState(chooseAudience, IDLE);
  const uid = useId();
  const failed = state.kind === "failed" ? state : null;
  const chosen = failed?.typed ?? audience ?? "";
  return (
    <div className="mg-form-wrap">
      <Saved state={state} />
      <form
        key={state.kind === "idle" ? 0 : state.seq}
        className="mg-form"
        action={action}
        noValidate
      >
        <fieldset
          className="st-choices"
          aria-invalid={failed !== null}
          aria-describedby={failed !== null ? `${uid}-error` : undefined}
        >
          <legend className="sh-hidden">Who this workspace is for</legend>
          {AUDIENCE_ORDER.map((a, i) => (
            <label key={a} className="st-choice" style={{ "--i": i } as React.CSSProperties}>
              <input type="radio" name="audience" value={a} defaultChecked={chosen === a} />
              <span className="st-choice-dot" aria-hidden="true" />
              <span className="st-choice-words">
                <span className="st-choice-name">{AUDIENCE_WORDS[a].name}</span>
                <span className="muted">{AUDIENCE_WORDS[a].says}</span>
              </span>
            </label>
          ))}
        </fieldset>
        <p className="mg-hint muted">
          You can change this until the workspace&apos;s first live payment has gone through.
        </p>
        {failed !== null && (
          <p id={`${uid}-error`} className="form-error" role="alert">
            {failed.message}
          </p>
        )}
        <div className="mg-actions">
          <Submit pending={pending} label="Save who it's for" />
        </div>
      </form>
    </div>
  );
}

/** Owners of a sandbox: more pretend naira, so a test never gets stuck. */
export function RefillForm() {
  const [state, action, pending] = useActionState(refillSandbox, IDLE);
  return (
    <div className="mg-form-wrap">
      <Saved state={state} />
      <form className="mg-form" action={action}>
        <p className="mg-hint muted">
          Fills the practice balance back up to ₦2,000,000. No real money moves.
        </p>
        {state.kind === "failed" && (
          <p className="form-error" role="alert">
            {state.message}
          </p>
        )}
        <div className="mg-actions">
          <Submit pending={pending} label="Refill the sandbox" busy="Refilling" />
        </div>
      </form>
    </div>
  );
}
