import type { v1 } from "@ase/contracts";
import type { WorkspaceResponse } from "../../_lib/member-api";
import { DeskHome } from "./DeskHome";
import { FounderHome } from "./FounderHome";
import { HouseholdHome } from "./HouseholdHome";
import "./home.css";

export type Role = v1.Membership["role"];

/** Approvals are for owners and approvers; payees for owners and payers (ADR 0018). */
export const canApprove = (role: Role) => role === "owner" || role === "approver";
export const canSeePayees = (role: Role) => role === "owner" || role === "payer";

/**
 * The home, by who Àṣẹ works for (screens 46, 47 and 48). Only a workspace
 * that finished onboarding gets one; the page decides that.
 */
export function Home({ workspace, role }: { workspace: WorkspaceResponse; role: Role }) {
  // Rendered on the server, so the countdowns match what the server saw.
  const nowMs = Date.now();
  switch (workspace.audience) {
    case "founder":
      return <FounderHome workspace={workspace} role={role} nowMs={nowMs} />;
    case "business":
      return <DeskHome workspace={workspace} role={role} nowMs={nowMs} />;
    case "household":
    case null:
      // The page sends only set-up workspaces here, so null does not happen.
      return <HouseholdHome workspace={workspace} role={role} nowMs={nowMs} />;
  }
}

export interface HomeProps {
  readonly workspace: WorkspaceResponse;
  readonly role: Role;
  readonly nowMs: number;
}
