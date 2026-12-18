"use client";

import { useState, useTransition } from "react";
import { formatAmount } from "../../_lib/wire";
import type { MemberItem } from "../../_lib/member-api";
import { changeRole, removePerson, type PeopleResult } from "./actions";
import { RoleFields } from "./RoleFields";
import { initials, minorToTyped, personLabel, ROLE_WORDS, type Role } from "./roles";

const joined = new Intl.DateTimeFormat("en-GB", {
  day: "numeric",
  month: "short",
  year: "numeric",
  timeZone: "Africa/Lagos",
});

/**
 * Everyone in the workspace. Owners can change a role or remove someone;
 * the API refuses anything that would leave no owner (rule 6).
 */
export function PeopleList({
  members,
  me,
  canManage,
  roles,
}: {
  members: readonly MemberItem[];
  me: string;
  canManage: boolean;
  roles: readonly Role[];
}) {
  return (
    <ul className="mg-list">
      {members.map((m, i) => (
        <Person
          key={m.userId}
          member={m}
          isMe={m.userId === me}
          canManage={canManage}
          roles={roles}
          delay={Math.min(i, 10) * 40}
        />
      ))}
    </ul>
  );
}

function Person({
  member: m,
  isMe,
  canManage,
  roles,
  delay,
}: {
  member: MemberItem;
  isMe: boolean;
  canManage: boolean;
  roles: readonly Role[];
  delay: number;
}) {
  const [mode, setMode] = useState<"view" | "edit" | "remove">("view");
  const [result, setResult] = useState<PeopleResult | null>(null);
  const [pending, start] = useTransition();
  const label = personLabel(m);
  const run = (job: () => Promise<PeopleResult>) => {
    setResult(null);
    start(async () => {
      const r = await job();
      setResult(r);
      if (r.ok) setMode("view");
    });
  };

  return (
    <li
      className={`mg-card${mode !== "view" ? " is-open" : ""}`}
      style={{ animationDelay: `${delay}ms` }}
    >
      <div className="mg-card-main">
        <span className="mg-avatar mg-avatar--person" aria-hidden="true">
          {initials(label)}
        </span>
        <div className="mg-card-words">
          <p className="mg-card-title">
            {label}
            {isMe && <span className="mg-you">You</span>}
          </p>
          <p className="muted">
            {m.email !== null && m.email !== label ? `${m.email} · ` : ""}
            Joined {joined.format(Date.parse(m.joinedAt))}
          </p>
        </div>
        <span className={`mg-role mg-role--${m.role}`}>
          {ROLE_WORDS[m.role].name}
          {m.approvalLimit !== null && (
            <span className="mono"> · up to {formatAmount(m.approvalLimit)}</span>
          )}
        </span>
      </div>

      {canManage && mode === "edit" && (
        <form
          className="mg-card-form mg-form"
          onSubmit={(e) => {
            e.preventDefault();
            const f = new FormData(e.currentTarget);
            const text = (key: string) => {
              const v = f.get(key);
              return typeof v === "string" ? v : "";
            };
            const role = text("role");
            const limit = text("limit");
            run(() => changeRole(m.userId, role, limit));
          }}
        >
          <RoleFields
            roles={roles.includes(m.role) ? roles : [m.role, ...roles]}
            role={m.role}
            limit={m.approvalLimit === null ? "" : minorToTyped(m.approvalLimit.minor)}
          />
          <div className="mg-actions">
            <button type="submit" className="button button--primary" disabled={pending}>
              <span className="button-label">
                <span>{pending ? "Saving" : "Save role"}</span>
                <span aria-hidden="true">{pending ? "Saving" : "Save role"}</span>
              </span>
            </button>
            <button type="button" className="link-button" onClick={() => setMode("view")}>
              Cancel
            </button>
          </div>
        </form>
      )}

      {canManage && mode === "remove" && (
        <div className="mg-card-form mg-confirm" role="group" aria-label={`Remove ${label}`}>
          <p>
            {isMe
              ? "Remove yourself? You lose access to this workspace at once."
              : `Remove ${label}? They lose access at once. Payments they approved stay as they are.`}
          </p>
          <div className="mg-actions">
            <button
              type="button"
              className="button button--danger"
              disabled={pending}
              onClick={() => run(() => removePerson(m.userId))}
            >
              <span className="button-label">
                <span>{pending ? "Removing" : "Remove"}</span>
                <span aria-hidden="true">{pending ? "Removing" : "Remove"}</span>
              </span>
            </button>
            <button type="button" className="link-button" onClick={() => setMode("view")}>
              Keep {isMe ? "me" : "them"}
            </button>
          </div>
        </div>
      )}

      {result?.ok === false && (
        <p className="form-error mg-card-error" role="alert">
          {result.message}
        </p>
      )}

      {canManage && mode === "view" && (
        <div className="mg-card-actions">
          <button
            type="button"
            className="link-button"
            onClick={() => {
              setResult(null);
              setMode("edit");
            }}
            aria-label={`Change role for ${label}`}
          >
            Change role
          </button>
          <button
            type="button"
            className="link-button mg-danger-link"
            onClick={() => {
              setResult(null);
              setMode("remove");
            }}
            aria-label={`Remove ${label}`}
          >
            Remove
          </button>
        </div>
      )}
    </li>
  );
}
