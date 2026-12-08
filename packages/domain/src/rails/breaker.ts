/**
 * The circuit breaker (blueprint section 4, ADR 0009 section 2.6).
 *
 * 5 failures within 60 s open it for 30 s; then exactly one trial call is
 * allowed. Its success closes the breaker, its failure opens it again.
 * Pure: the caller stores the state and passes `now` in.
 */
import type { Instant } from "../time/instant";

export const BREAKER_FAILURES = 5;
export const BREAKER_WINDOW_MS = 60_000;
export const BREAKER_OPEN_MS = 30_000;
/** A trial that never reports back frees the slot after this long. */
export const BREAKER_TRIAL_TIMEOUT_MS = 30_000;

export type BreakerState =
  /** `failures`: times of recent failures, oldest first, within the window. */
  | { readonly kind: "closed"; readonly failures: readonly Instant[] }
  | { readonly kind: "open"; readonly until: Instant }
  /** `trialAt`: when the one trial call was handed out, or null if not yet. */
  | { readonly kind: "half_open"; readonly trialAt: Instant | null };

export const CLOSED: BreakerState = Object.freeze({ kind: "closed", failures: Object.freeze([]) });

export type CallOutcome = "ok" | "failure";

/** The state as it stands at `now`, once time has done its work. */
function settle(state: BreakerState, now: Instant): BreakerState {
  if (state.kind === "open" && now >= state.until) return { kind: "half_open", trialAt: null };
  if (
    state.kind === "half_open" &&
    state.trialAt !== null &&
    now - state.trialAt >= BREAKER_TRIAL_TIMEOUT_MS
  ) {
    return { kind: "half_open", trialAt: null };
  }
  return state;
}

export interface Permission {
  readonly allowed: boolean;
  /** True when this call is the single trial of a half-open breaker. */
  readonly trial: boolean;
  /** Store this, whether or not the call is allowed. */
  readonly next: BreakerState;
}

/** May a call go out at `now`? Taking the trial slot is part of the answer. */
export function requestCall(state: BreakerState, now: Instant): Permission {
  const s = settle(state, now);
  switch (s.kind) {
    case "closed":
      return { allowed: true, trial: false, next: s };
    case "open":
      return { allowed: false, trial: false, next: s };
    case "half_open":
      if (s.trialAt !== null) return { allowed: false, trial: false, next: s };
      return { allowed: true, trial: true, next: { kind: "half_open", trialAt: now } };
  }
}

/** Record how a call ended. A late report from before a trial is still a fact. */
export function recordCall(state: BreakerState, outcome: CallOutcome, now: Instant): BreakerState {
  const s = settle(state, now);
  if (s.kind === "half_open") {
    return outcome === "ok" ? CLOSED : { kind: "open", until: (now + BREAKER_OPEN_MS) as Instant };
  }
  if (s.kind === "open") {
    // A call that started before the breaker opened; the breaker stays open.
    return s;
  }
  if (outcome === "ok") return s;
  const recent = [...s.failures.filter((t) => now - t < BREAKER_WINDOW_MS), now];
  if (recent.length >= BREAKER_FAILURES) {
    return { kind: "open", until: (now + BREAKER_OPEN_MS) as Instant };
  }
  return { kind: "closed", failures: recent };
}

export const isBreakerOpen = (state: BreakerState, now: Instant): boolean => {
  const s = settle(state, now);
  return s.kind === "open" || (s.kind === "half_open" && s.trialAt !== null);
};
