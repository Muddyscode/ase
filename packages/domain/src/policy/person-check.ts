/**
 * Payments that always need a person, whatever the amount (ADR 0016 rule 13):
 *
 * - the first payment to a saved payee, unless a person's yes when a
 *   repeating payment was set up already covers it (unit 68, rule 4: the
 *   caller then passes payeeHasSettled as null);
 * - a payment in the ladder's night (22:00 to 06:00 Lagos by default),
 *   unless the mandate says it may pay at night;
 * - a payment to a payee whose bank details changed within the ladder's
 *   hold (24 hours by default).
 *
 * Like the workspace pause, the check is added after the thirteen decision
 * checks and only when one of these applies, so other decisions are
 * unchanged. It can only make a decision stricter: an approval becomes a
 * review; a review or a block stays as it was.
 */
import type { Instant } from "../time/instant";
import type { CheckDetails } from "./hard-rules";
import type { Decision } from "./merge";
import { strictest } from "./outcome";

const HOUR_MS = 3_600_000;
const CLOCK = /^([01][0-9]|2[0-3]):[0-5][0-9]/;

/** What the rule needs to know, read when the decision is made. */
export interface PersonRuleFacts {
  /**
   * For a saved payee (transfers and bills): whether a payment to it has
   * settled before. Null when it doesn't matter: a card pays a merchant, not
   * a payee, and a set-up yes already covers a first payment.
   */
  readonly payeeHasSettled: boolean | null;
  /** When the payee's bank details changed (it replaced another); null if they never did. */
  readonly bankChangedAt: Instant | null;
  readonly bankChangeHoldHours: number;
  /** The ladder's night, as "HH:MM" local times, and its time zone. */
  readonly nightStarts: string;
  readonly nightEnds: string;
  readonly timezone: string;
  /** The mandate in force lets the agent pay at night (fuel and power do). */
  readonly allowNight: boolean;
}

export interface NeedsPersonCheck {
  readonly rule: "needs_person";
  readonly outcome: "review";
  readonly code: "needs_person";
  readonly message: string;
  readonly details: CheckDetails;
}

/** "HH:MM" on the 24-hour clock in `timezone` at `at`. */
export function localClock(at: Instant, timezone: string): string {
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone: timezone,
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).formatToParts(new Date(at));
  const hour = parts.find((p) => p.type === "hour")?.value ?? "00";
  const minute = parts.find((p) => p.type === "minute")?.value ?? "00";
  return `${hour}:${minute}`;
}

const clock = (value: string): string => {
  const match = CLOCK.exec(value);
  if (match === null) throw new RangeError(`not a time of day: ${value}`);
  return match[0];
};

/** Whether "HH:MM" falls in [starts, ends), across midnight when starts is later than ends. */
export function inNight(time: string, starts: string, ends: string): boolean {
  const t = clock(time);
  const s = clock(starts);
  const e = clock(ends);
  return s > e ? t >= s || t < e : t >= s && t < e;
}

export interface PersonReasons {
  readonly firstPayment: boolean;
  readonly night: boolean;
  /** Set while the payee's new bank details are on hold. */
  readonly holdUntil: Instant | null;
  readonly localTime: string;
}

export function personReasons(facts: PersonRuleFacts, now: Instant): PersonReasons {
  const localTime = localClock(now, facts.timezone);
  const holdEnds =
    facts.bankChangedAt === null
      ? null
      : ((facts.bankChangedAt + facts.bankChangeHoldHours * HOUR_MS) as Instant);
  return {
    firstPayment: facts.payeeHasSettled === false,
    night: !facts.allowNight && inNight(localTime, facts.nightStarts, facts.nightEnds),
    holdUntil: holdEnds !== null && holdEnds > now ? holdEnds : null,
    localTime,
  };
}

export function needsPersonCheck(r: PersonReasons): NeedsPersonCheck {
  const why: string[] = [];
  if (r.firstPayment) why.push("it is the first payment to this payee");
  if (r.holdUntil !== null) {
    why.push(
      `the payee's bank details changed and are on hold until ${new Date(r.holdUntil).toISOString()}`,
    );
  }
  if (r.night)
    why.push(`it is ${r.localTime} at night and the mandate doesn't allow night payments`);
  return Object.freeze({
    rule: "needs_person",
    outcome: "review",
    code: "needs_person",
    message: `A person approves this payment: ${why.join("; ")}.`,
    details: Object.freeze({
      first_payment: r.firstPayment,
      night: r.night,
      local_time: r.localTime,
      bank_change_hold_until: r.holdUntil === null ? null : new Date(r.holdUntil).toISOString(),
    }),
  });
}

/**
 * The decision with rule 13 applied. None of the three applies: the same
 * decision. One or more: the check is added (or replaced, so it is never
 * there twice) and an approval becomes a review.
 */
export function withPersonRules(
  decision: Decision,
  facts: PersonRuleFacts,
  now: Instant,
): Decision {
  const r = personReasons(facts, now);
  const others = decision.checks.filter((c) => c.rule !== "needs_person");
  if (!r.firstPayment && !r.night && r.holdUntil === null) {
    return others.length === decision.checks.length
      ? decision
      : Object.freeze({ outcome: decision.outcome, checks: Object.freeze(others) });
  }
  return Object.freeze({
    outcome: strictest(decision.outcome, "review"),
    checks: Object.freeze([...others, needsPersonCheck(r)]),
  });
}
