"use client";

import { useActionState, useState, useTransition } from "react";
import { CopyButton } from "../../_components/CopyButton";
import { CheckIcon } from "../../_components/Icons";
import type { InvitationItem } from "../../_lib/member-api";
import { formatAmount } from "../../_lib/wire";
import { invitePerson, revokeInvitation, type InviteState, type PeopleResult } from "./actions";
import { RoleFields } from "./RoleFields";
import { expiresIn, ROLE_WORDS, type Role } from "./roles";

const IDLE: InviteState = { kind: "idle" };

const until = new Intl.DateTimeFormat("en-GB", {
  day: "numeric",
  month: "long",
  timeZone: "Africa/Lagos",
});

/** Owners only: invite someone by email (rule 10). The link is shown once. */
export function InviteForm({ roles }: { roles: readonly Role[] }) {
  const [state, action, pending] = useActionState(invitePerson, IDLE);
  const typed =
    state.kind === "failed" ? state.typed : { email: "", role: roles[1] ?? "owner", limit: "" };

  return (
    <div className="mg-form-wrap">
      {state.kind === "invited" && (
        <div className="mg-saved" role="status">
          <span className="mg-saved-mark">
            <CheckIcon />
          </span>
          <div className="mg-link-wrap">
            <p>
              Invitation ready for <strong>{state.email}</strong>. Invitations aren&apos;t emailed
              yet, so send them this link yourself. It works once, for that email, until{" "}
              {until.format(Date.parse(state.expiresAt))}.
            </p>
            <div className="dev-code mg-link">
              <code className="mono">{state.link}</code>
              <CopyButton text={state.link} />
            </div>
            <p className="muted">
              This link is not shown again. If it&apos;s lost, revoke it and invite them again.
            </p>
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
          <label htmlFor="invite-email">Email</label>
          <input
            id="invite-email"
            name="email"
            type="email"
            inputMode="email"
            autoComplete="off"
            autoCapitalize="none"
            spellCheck={false}
            defaultValue={typed.email}
            placeholder="The address they sign in with"
            aria-invalid={state.kind === "failed"}
            aria-describedby={state.kind === "failed" ? "invite-error" : undefined}
            required
          />
        </div>
        <RoleFields roles={roles} role={typed.role} limit={typed.limit} />
        {state.kind === "failed" && (
          <p id="invite-error" className="form-error" role="alert">
            {state.message}
          </p>
        )}
        <div className="mg-actions">
          <button type="submit" className="button button--primary" disabled={pending}>
            <span className="button-label">
              <span>{pending ? "Making the link" : "Make invitation link"}</span>
              <span aria-hidden="true">{pending ? "Making the link" : "Make invitation link"}</span>
            </span>
          </button>
        </div>
      </form>
    </div>
  );
}

/** Invitations not used yet. Revoking one stops its link working. */
export function OpenInvitations({
  items,
  nowMs,
}: {
  items: readonly InvitationItem[];
  nowMs: number;
}) {
  return (
    <ul className="mg-list mg-list--quiet">
      {items.map((inv) => (
        <Invitation key={inv.id} inv={inv} nowMs={nowMs} />
      ))}
    </ul>
  );
}

function Invitation({ inv, nowMs }: { inv: InvitationItem; nowMs: number }) {
  const [pending, start] = useTransition();
  const [result, setResult] = useState<PeopleResult | null>(null);
  const left = expiresIn(inv.expiresAt, nowMs);
  return (
    <li className="mg-card mg-card--row">
      <div className="mg-card-words">
        <p className="mg-card-title">{inv.email}</p>
        <p className="muted">
          {ROLE_WORDS[inv.role].name}
          {inv.approvalLimit !== null && ` · up to ${formatAmount(inv.approvalLimit)}`} ·{" "}
          {left === "expired" ? "Expired" : `Expires ${left}`}
        </p>
        {result?.ok === false && (
          <p className="form-error" role="alert">
            {result.message}
          </p>
        )}
      </div>
      <button
        type="button"
        className="link-button mg-danger-link"
        disabled={pending}
        aria-label={`Revoke the invitation for ${inv.email}`}
        onClick={() =>
          start(async () => {
            setResult(await revokeInvitation(inv.id));
          })
        }
      >
        {pending ? "Revoking" : "Revoke"}
      </button>
    </li>
  );
}
