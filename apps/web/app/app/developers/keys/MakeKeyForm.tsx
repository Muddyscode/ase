"use client";

import Link from "next/link";
import { useActionState, useId } from "react";
import { makeKeyFromRequest, type MakeField, type MakeState } from "../actions";
import { SecretOnce } from "../SecretOnce";

const IDLE: MakeState = { kind: "idle" };
const EMPTY = { agentId: "", limitPerPayment: "", limitPerDay: "", limitRequestsPerMinute: "" };

/**
 * Rule 41: the approved request says what the key may do; here you say which
 * agent holds it and how far it may go. Empty limits mean none, and your
 * rules still apply to every payment.
 */
export function MakeKeyForm({
  requestId,
  agents,
  checkUrl,
}: {
  requestId: string;
  agents: readonly { readonly id: string; readonly name: string }[];
  checkUrl: string | null;
}) {
  const [state, action, pending] = useActionState(makeKeyFromRequest, IDLE);
  const uid = useId();
  const id = (n: string) => `${uid}-${n}`;
  if (state.kind === "made") {
    const check =
      checkUrl === null
        ? null
        : `curl ${checkUrl} -H "Authorization: Bearer ${state.revealed.secret}"`;
    return (
      <div className="dv-actions">
        <SecretOnce title="Your new key" secret={state.revealed.secret} check={check} />
        <p className="muted">
          Once it&apos;s copied,{" "}
          <Link href={`/app/developers/keys/${state.revealed.keyId}`}>open the key</Link> to see its
          limits.
        </p>
      </div>
    );
  }
  const failed = state.kind === "failed" ? state : null;
  const typed = failed?.typed ?? { ...EMPTY, agentId: agents.length === 1 ? agents[0]!.id : "" };
  const wrong = (f: MakeField) => failed?.field === f;
  const described = (f: MakeField, hint?: string) =>
    wrong(f) ? id("error") : hint === undefined ? undefined : id(hint);

  const money = (field: "limitPerPayment" | "limitPerDay", label: string, hint: string) => (
    <div className="mg-field mg-field--grow">
      <label htmlFor={id(field)}>{label}</label>
      <div className="mg-money">
        <span aria-hidden="true">₦</span>
        <input
          id={id(field)}
          name={field}
          inputMode="decimal"
          autoComplete="off"
          placeholder="No limit"
          defaultValue={typed[field]}
          className="mono"
          aria-invalid={wrong(field)}
          aria-describedby={described(field, `${field}-hint`)}
        />
      </div>
      <p id={id(`${field}-hint`)} className="mg-hint muted">
        {hint}
      </p>
    </div>
  );

  if (agents.length === 0) {
    return (
      <p className="muted">
        This workspace has no agent to hold the key yet. Add one under Agents, then come back.
      </p>
    );
  }

  return (
    <form
      key={state.kind === "idle" ? 0 : state.seq}
      className="mg-form"
      action={action}
      noValidate
    >
      <input type="hidden" name="requestId" value={requestId} />
      <div className="mg-field">
        <label htmlFor={id("agent")}>Which agent holds it?</label>
        <select
          id={id("agent")}
          name="agentId"
          defaultValue={typed.agentId}
          aria-invalid={wrong("agentId")}
          aria-describedby={described("agentId")}
        >
          <option value="" disabled>
            Choose an agent
          </option>
          {agents.map((a) => (
            <option key={a.id} value={a.id}>
              {a.name}
            </option>
          ))}
        </select>
      </div>
      <div className="mg-row">
        {money("limitPerPayment", "One payment, at most", "Leave empty for no limit.")}
        {money("limitPerDay", "Each day, at most", "At least the limit for one payment.")}
      </div>
      <div className="mg-field">
        <label htmlFor={id("rpm")}>Requests a minute</label>
        <input
          id={id("rpm")}
          name="limitRequestsPerMinute"
          inputMode="numeric"
          autoComplete="off"
          placeholder="No limit"
          defaultValue={typed.limitRequestsPerMinute}
          className="mono dv-short"
          aria-invalid={wrong("limitRequestsPerMinute")}
          aria-describedby={described("limitRequestsPerMinute", "rpm-hint")}
        />
        <p id={id("rpm-hint")} className="mg-hint muted">
          From 1 to 600. A runaway agent stops here first.
        </p>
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
            <span>{pending ? "Making it" : "Make the key"}</span>
            <span aria-hidden="true">{pending ? "Making it" : "Make the key"}</span>
          </span>
        </button>
      </div>
    </form>
  );
}
