import type { v1 } from "@ase/contracts";

type Role = v1.Membership["role"];
type Audience = v1.Audience;

/** One thing to do before the first payment, and whether it is done. */
export interface FirstDayStep {
  readonly id: "key" | "payees" | "limits" | "team";
  readonly title: string;
  readonly detail: string;
  readonly href: string;
  /** The link's words while the step is open, and once it is done. */
  readonly action: string;
  readonly doneAction: string;
  readonly done: boolean;
  /** Nobody has to do it; a household often has no one else. */
  readonly optional: boolean;
}

/**
 * What the page could read. A null is a read that failed or that this role
 * may not make: that step is left out rather than shown as not done, so the
 * page never asks for something already finished.
 */
export interface FirstDayFacts {
  readonly role: Role;
  readonly audience: Audience | null;
  readonly liveKeys: number | null;
  readonly payees: number | null;
  /**
   * Rule sets a person has saved at least once. Every workspace starts with
   * default limits on its payments desk, so a rule set existing proves
   * nothing; a second version means someone looked and chose.
   */
  readonly savedLimits: number | null;
  readonly members: number | null;
  readonly invitations: number | null;
}

/**
 * Screen 63. Each step is the owner's or a payer's to do, in the order a first
 * payment needs them: a key so the agent can ask, someone to pay, limits on
 * what it may spend, and someone to approve. Each ticks itself from what is
 * already in the workspace, so nothing here is a checkbox a person can lie to.
 */
export function firstDaySteps(f: FirstDayFacts): FirstDayStep[] {
  const owner = f.role === "owner";
  const steps: FirstDayStep[] = [];

  if (owner && f.liveKeys !== null) {
    steps.push({
      id: "key",
      title: "Make a key for your agent",
      detail: "Your agent signs every request with it. Sandbox keys move fake money only.",
      href: "/app/developers",
      action: "Make a key",
      doneAction: "See keys",
      done: f.liveKeys > 0,
      optional: false,
    });
  }
  if ((owner || f.role === "payer") && f.payees !== null) {
    steps.push({
      id: "payees",
      title: "Add who you pay",
      detail: "A bank account is checked against the bank's own name for it before it is used.",
      href: "/app/payees",
      action: "Add a payee",
      doneAction: "See payees",
      done: f.payees > 0,
      optional: false,
    });
  }
  if (owner && f.savedLimits !== null) {
    steps.push({
      id: "limits",
      title: "Set what the agent may spend",
      detail:
        "Every workspace starts with careful defaults. Save your own budget, the most for one payment, and the line above which a person approves.",
      href: "/app/mandates",
      action: "Set limits",
      doneAction: "See limits",
      done: f.savedLimits > 0,
      optional: false,
    });
  }
  if (owner && f.members !== null && f.invitations !== null) {
    steps.push({
      id: "team",
      title: "Invite someone to approve",
      detail:
        f.audience === "household"
          ? "Optional. A second person can answer when you can't."
          : "Payments above your line wait for them, so nothing waits on you alone.",
      href: "/app/people",
      action: "Invite someone",
      doneAction: "See people",
      done: f.members > 1 || f.invitations > 0,
      optional: f.audience === "household",
    });
  }
  return steps;
}

/** "2 of 4 done", counting only the steps someone has to do. */
export function progress(steps: readonly FirstDayStep[]): { done: number; of: number } {
  const needed = steps.filter((s) => !s.optional);
  return { done: needed.filter((s) => s.done).length, of: needed.length };
}

/** The step to point at: the first one still open, needed before optional. */
export function nextStep(steps: readonly FirstDayStep[]): FirstDayStep | null {
  return (
    steps.find((s) => !s.done && !s.optional) ?? steps.find((s) => !s.done && s.optional) ?? null
  );
}
