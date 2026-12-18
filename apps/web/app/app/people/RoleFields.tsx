"use client";

import { useId, useState } from "react";
import { ROLE_WORDS, type Role } from "./roles";

/**
 * A role and, for an approver, the naira limit they approve up to. Only an
 * approver has a limit (migration 0021), so the field shows only for them.
 */
export function RoleFields({
  roles,
  role: startRole,
  limit: startLimit,
}: {
  roles: readonly Role[];
  role: string;
  limit: string;
}) {
  const [role, setRole] = useState(startRole);
  const uid = useId();
  const words = ROLE_WORDS[role as Role] as (typeof ROLE_WORDS)[Role] | undefined;
  return (
    <>
      <div className="mg-row">
        <div className="mg-field">
          <label htmlFor={`${uid}-role`}>Role</label>
          <select
            id={`${uid}-role`}
            name="role"
            value={role}
            onChange={(e) => setRole(e.target.value)}
            aria-describedby={`${uid}-does`}
          >
            {roles.map((r) => (
              <option key={r} value={r}>
                {ROLE_WORDS[r].name}
              </option>
            ))}
          </select>
        </div>
        {role === "approver" && (
          <div className="mg-field mg-field--grow mg-appear">
            <label htmlFor={`${uid}-limit`}>Approves up to</label>
            <div className="mg-money">
              <span aria-hidden="true">₦</span>
              <input
                id={`${uid}-limit`}
                name="limit"
                inputMode="numeric"
                autoComplete="off"
                defaultValue={startLimit}
                placeholder="250,000"
                className="mono"
              />
            </div>
          </div>
        )}
      </div>
      <p id={`${uid}-does`} className="mg-hint muted" aria-live="polite">
        {words?.does ?? ""}
      </p>
    </>
  );
}
