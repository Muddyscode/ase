"use client";

import { useActionState, useId } from "react";
import { CheckIcon } from "../../../_components/Icons";
import { addWebhook, type WebhookState } from "../actions";
import { SecretOnce } from "../SecretOnce";
import { EVENT_ORDER, EVENT_WORDS } from "../words";

const IDLE: WebhookState = { kind: "idle" };

/** An https address on the public internet, and what to tell it about. */
export function WebhookForm() {
  const [state, action, pending] = useActionState(addWebhook, IDLE);
  const uid = useId();
  const id = (n: string) => `${uid}-${n}`;
  const failed = state.kind === "failed" ? state : null;
  const typed = failed?.typed ?? { url: "", events: EVENT_ORDER };
  return (
    <div className="mg-form-wrap">
      {state.kind === "added" && (
        <SecretOnce title={`Signing secret for ${state.url}`} secret={state.secret} />
      )}
      <form
        key={state.kind === "idle" ? 0 : state.seq}
        className="mg-form"
        action={action}
        noValidate
      >
        <div className="mg-field">
          <label htmlFor={id("url")}>Address</label>
          <input
            id={id("url")}
            name="url"
            type="url"
            inputMode="url"
            autoComplete="off"
            spellCheck={false}
            placeholder="https://example.com/hooks/ase"
            defaultValue={typed.url}
            className="mono"
            aria-invalid={failed?.field === "url"}
            aria-describedby={failed?.field === "url" ? id("error") : id("url-hint")}
          />
          <p id={id("url-hint")} className="mg-hint muted">
            https only, on the public internet.
          </p>
        </div>
        <fieldset
          className="dv-scopes dv-scopes--grid"
          aria-invalid={failed?.field === "events"}
          aria-describedby={failed?.field === "events" ? id("error") : undefined}
        >
          <legend>Tell it when a payment is</legend>
          {EVENT_ORDER.map((e) => (
            <label key={e} className="dv-scope">
              <input
                type="checkbox"
                name="events"
                value={e}
                defaultChecked={typed.events.includes(e)}
              />
              <span className="dv-scope-box" aria-hidden="true">
                <CheckIcon />
              </span>
              <span className="dv-scope-words">
                <span>{EVENT_WORDS[e]}</span>
              </span>
            </label>
          ))}
        </fieldset>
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
              <span>{pending ? "Adding" : "Add the address"}</span>
              <span aria-hidden="true">{pending ? "Adding" : "Add the address"}</span>
            </span>
          </button>
        </div>
      </form>
    </div>
  );
}
