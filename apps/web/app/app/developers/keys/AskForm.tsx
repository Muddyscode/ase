"use client";

import { useActionState, useId } from "react";
import { CheckIcon } from "../../../_components/Icons";
import { askForKey, type AskState } from "../actions";
import { SCOPE_ORDER, SCOPE_WORDS } from "../words";

const IDLE: AskState = { kind: "idle" };

/**
 * Rule 39: every key starts as a request that àṣẹ approves. The kind of
 * money is the workspace's own, so it is said, not asked.
 */
export function AskForm({ mode }: { mode: "sandbox" | "live" }) {
  const [state, action, pending] = useActionState(askForKey, IDLE);
  const uid = useId();
  const id = (n: string) => `${uid}-${n}`;
  const failed = state.kind === "failed" ? state : null;
  const typed = failed?.typed ?? { purpose: "", scopes: ["payments:create", "receipts:read"] };
  return (
    <div className="mg-form-wrap">
      {state.kind === "asked" && (
        <div className="mg-saved" role="status">
          <span className="mg-saved-mark">
            <CheckIcon />
          </span>
          <div>
            <p>Asked. The answer shows under Requests once àṣẹ has looked at it.</p>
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
          <label htmlFor={id("purpose")}>What will the agent do with it?</label>
          <textarea
            id={id("purpose")}
            name="purpose"
            rows={3}
            maxLength={1000}
            defaultValue={typed.purpose}
            placeholder="Pays our suppliers' invoices once the stock arrives"
            aria-invalid={failed?.field === "purpose"}
            aria-describedby={failed?.field === "purpose" ? id("error") : undefined}
          />
        </div>
        <fieldset
          className="dv-scopes"
          aria-invalid={failed?.field === "scopes"}
          aria-describedby={failed?.field === "scopes" ? id("error") : undefined}
        >
          <legend>What may the key do?</legend>
          {SCOPE_ORDER.map((s) => (
            <label key={s} className="dv-scope">
              <input
                type="checkbox"
                name="scopes"
                value={s}
                defaultChecked={typed.scopes.includes(s)}
              />
              <span className="dv-scope-box" aria-hidden="true">
                <CheckIcon />
              </span>
              <span className="dv-scope-words">
                <span>{SCOPE_WORDS[s].name}</span>
                <span className="muted">{SCOPE_WORDS[s].does}</span>
              </span>
            </label>
          ))}
        </fieldset>
        <p className="mg-hint muted">
          {mode === "live"
            ? "For live money, because this workspace is live."
            : "For the sandbox, because this workspace is a sandbox."}
        </p>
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
              <span>{pending ? "Asking" : "Ask for a key"}</span>
              <span aria-hidden="true">{pending ? "Asking" : "Ask for a key"}</span>
            </span>
          </button>
        </div>
      </form>
    </div>
  );
}
