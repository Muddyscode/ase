/**
 * The workspace pause (ADR 0017, rules 20 to 22, D3 a; ADR 0018, 4.1).
 *
 * While a workspace is paused, a payment the agent could have made alone
 * waits for a person instead. Nothing is refused and nothing is lost: the
 * pause only ever makes a decision stricter, never looser.
 *
 * The check is added after the thirteen decision checks, like a later FX
 * check, and only while the workspace is paused, so decisions made while it
 * is running are unchanged.
 */
import type { Instant } from "../time/instant";
import type { CheckDetails } from "./hard-rules";
import type { Decision } from "./merge";
import { strictest } from "./outcome";

/** The pause in force when the decision is made. */
export interface PauseState {
  /** null: paused until someone resumes. */
  readonly pausedUntil: Instant | null;
}

export interface WorkspacePausedCheck {
  readonly rule: "workspace_paused";
  readonly outcome: "review";
  readonly code: "workspace_paused";
  readonly message: string;
  readonly details: CheckDetails;
}

export function workspacePausedCheck(pause: PauseState): WorkspacePausedCheck {
  const until = pause.pausedUntil === null ? null : new Date(pause.pausedUntil).toISOString();
  return Object.freeze({
    rule: "workspace_paused",
    outcome: "review",
    code: "workspace_paused",
    message:
      until === null
        ? "The workspace is paused until someone resumes it, so a person decides."
        : `The workspace is paused until ${until}, so a person decides.`,
    details: Object.freeze({ paused_until: until }),
  });
}

/**
 * The decision with the pause applied. Not paused: the same decision. Paused:
 * the check is added (or replaced, so it is never there twice) and an
 * approval becomes a review. A review or a block stays as it was.
 */
export function withPause(decision: Decision, pause: PauseState | null): Decision {
  if (pause === null) return decision;
  const others = decision.checks.filter((c) => c.rule !== "workspace_paused");
  return Object.freeze({
    outcome: strictest(decision.outcome, "review"),
    checks: Object.freeze([...others, workspacePausedCheck(pause)]),
  });
}
