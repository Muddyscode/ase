/**
 * What the supplier agent does next (ADR 0021, unit 65), as pure rules over
 * what was read. It never pays: it says when to look again, what to tell the
 * owner, and which bill to put to the engine and with how much authority.
 *
 *   - A bill that fits the owner's yes is paid from 09:00 Lagos time on its
 *     due date (rule 15), or at once when it is late.
 *   - A bill that needs a person is asked about from 09:00 the day before
 *     (rule 16), then on the next mornings, three times in all (rule 17).
 *   - A payment that ended with no money sent is tried again only when that
 *     makes sense: a bank or network error twice more, a refusal never.
 */
import { addDays, afterFailure, lagosDay, nextDue, type LocalDay } from "../repeating/repeating";
import { HELD_REMIND_MS, PAY_HOUR, attemptOutcome, lagosTime } from "../repeating/runs";
import { instant, type Instant } from "../time/instant";
import { InvalidSupplierError, type AskReason, type PlannedBill } from "./supplier";

/** Rule 17: a person is asked, or told, at most this many times about a bill. */
export const MOST_ASKS = 3;
/**
 * A question ends unanswered after 24 hours. One hour is allowed for, so a
 * question sent at 09:00 is asked again at 09:00 the next day, not the day after.
 */
const ASK_AGAIN_AFTER_MS = 23 * 60 * 60 * 1000;

/** The idempotency key of one try at a bill: replaying it never pays twice. */
export const billKey = (billId: string, attempt: number): string =>
  `supplier-bill:${billId}:${attempt}`;

/** Why an open bill is not being paid. `limit` and `rules` come from the engine's own checks. */
export const BILL_WAITS = [
  "supplier_needs_yes",
  "new_bank_details",
  "payee_removed",
  "supplier_stopped",
  /** A limit on the supplier agent's rules: which one is kept beside it. */
  "limit",
  /** Another of its rules, such as a new payee's waiting time. */
  "rules",
  /** The engine blocked its payment three times, such as when Claude's check says it doesn't fit. */
  "blocked",
  /** The sandbox made all the payments it may in a day. */
  "daily_limit",
  /** Asked three times and nobody answered. */
  "no_answer",
  "bank_error",
  "bank_refused",
  /** The bank sent the money back. */
  "returned",
] as const;
export type BillWait = (typeof BILL_WAITS)[number];
export const isBillWait = (v: string): v is BillWait =>
  (BILL_WAITS as readonly string[]).includes(v);

/** One payment made for a bill that ended with no money sent. */
export interface EndedTry {
  readonly status: string;
  readonly failureCode: string | null;
  /** It could pay with nobody asked, so if a person was, a check sent it to them. */
  readonly allowed: boolean;
  readonly madeAt: Instant;
  readonly endedAt: Instant;
}

export interface BillToPay {
  readonly amountMinor: bigint;
  readonly dueOn: LocalDay;
  /** Oldest first; only those since a person last said "try again". */
  readonly tries: readonly EndedTry[];
  readonly waitingFor: BillWait | null;
  readonly waitingSince: Instant | null;
  /** How many times people were told about `waitingFor`. */
  readonly told: number;
  readonly lookAt: Instant | null;
}

export type BillStep =
  /** Nothing to do before `at`; null: until someone changes something. */
  | { readonly kind: "wait"; readonly at: Instant | null }
  /** Tell the owner why it isn't paid, and wait. */
  | { readonly kind: "tell"; readonly code: BillWait }
  /** Put it to the engine: up to `upToMinor` nobody is asked. */
  | { readonly kind: "pay"; readonly upToMinor: bigint; readonly asks: boolean };

const STANDING_WAITS: Readonly<Partial<Record<AskReason, BillWait>>> = {
  supplier_needs_yes: "supplier_needs_yes",
  new_bank_details: "new_bank_details",
  payee_removed: "payee_removed",
  supplier_stopped: "supplier_stopped",
};

/** The first 09:00 Lagos time at or after `at`. */
export function morningFrom(at: Instant): Instant {
  const today = lagosTime(lagosDay(at), PAY_HOUR);
  return at <= today ? today : lagosTime(addDays(lagosDay(at), 1), PAY_HOUR);
}

/**
 * Whether to tell people again about what a bill waits for: on the first day,
 * then on the next two mornings.
 */
export function tellNow(bill: BillToPay, code: BillWait, now: Instant): boolean {
  if (bill.waitingFor !== code || bill.waitingSince === null) return true;
  return bill.told < MOST_ASKS && now >= nextTelling(bill.waitingSince, bill.told);
}

const nextTelling = (since: Instant, told: number): Instant =>
  lagosTime(addDays(lagosDay(since), told), PAY_HOUR);

function tellOrWait(bill: BillToPay, code: BillWait, now: Instant): BillStep {
  if (tellNow(bill, code, now)) return { kind: "tell", code };
  return {
    kind: "wait",
    at:
      bill.told < MOST_ASKS && bill.waitingSince !== null
        ? nextTelling(bill.waitingSince, bill.told)
        : null,
  };
}

/** Told once: only a person can move it on. */
const stopped = (bill: BillToPay, code: BillWait): BillStep =>
  bill.waitingFor === code ? { kind: "wait", at: null } : { kind: "tell", code };

/**
 * The most a bill may be with nobody asked (rule 7): what is left of its
 * supplier's week and the "ask me above" amount. Zero for a bill that may be a repeat (rule 11).
 */
export function mostUnasked(input: {
  readonly plan: PlannedBill;
  /** See `askAbove`. */
  readonly askAboveMinor: bigint;
}): bigint {
  if (input.plan.askBecause.includes("may_be_repeat")) return 0n;
  const left = input.plan.leftInWeekMinor;
  return left < input.askAboveMinor ? left : input.askAboveMinor;
}

/**
 * The "ask me above" amount. Whatever an owner sets, a bill above what one
 * person may approve always goes to people, because it needs two of them.
 */
export const askAbove = (thresholdMinor: bigint, singleApproverMaxMinor: bigint): bigint =>
  thresholdMinor < singleApproverMaxMinor ? thresholdMinor : singleApproverMaxMinor;

/** What to do now about an open bill that has no payment out. */
export function billStep(input: {
  readonly bill: BillToPay;
  readonly plan: PlannedBill;
  readonly askAboveMinor: bigint;
  readonly now: Instant;
}): BillStep {
  const { bill, plan, now } = input;
  const askAt = lagosTime(addDays(bill.dueOn, -1), PAY_HOUR);
  const standing = plan.askBecause.map((r) => STANDING_WAITS[r]).find((w) => w !== undefined);
  if (standing !== undefined) {
    return now < askAt ? { kind: "wait", at: askAt } : tellOrWait(bill, standing, now);
  }

  const upToMinor = mostUnasked(input);
  const asks = bill.amountMinor > upToMinor;
  const from = asks ? askAt : lagosTime(bill.dueOn, PAY_HOUR);
  if (now < from) return { kind: "wait", at: from };

  const last = bill.tries.at(-1);
  if (last !== undefined) {
    const held = afterTry(bill, last, asks, now);
    if (held !== null) return held;
  }
  if (bill.lookAt !== null && now < bill.lookAt) return { kind: "wait", at: bill.lookAt };
  return { kind: "pay", upToMinor, asks };
}

/** What the last try means for the next one; null when it may go now. */
function afterTry(bill: BillToPay, last: EndedTry, asks: boolean, now: Instant): BillStep | null {
  const until = (at: Instant): BillStep | null => (now < at ? { kind: "wait", at } : null);
  const outcome = attemptOutcome(last.status, last.failureCode);
  switch (outcome.kind) {
    case "declined": {
      // Nobody answered. If only its amount needed an answer and no longer
      // does, it pays. If a check asked, the check would only ask again.
      if (!asks && !last.allowed) return null;
      const unanswered = bill.tries.filter(
        (t) => (asks || t.allowed) && attemptOutcome(t.status, t.failureCode).kind === "declined",
      ).length;
      if (unanswered >= MOST_ASKS) return stopped(bill, "no_answer");
      return until(morningFrom(instant(last.madeAt + ASK_AGAIN_AFTER_MS)));
    }
    case "failed": {
      if (outcome.code === "blocked") {
        const blocked = bill.tries.filter((t) => t.status === "blocked").length;
        if (blocked >= MOST_ASKS) return stopped(bill, "blocked");
        return until(instant(last.madeAt + HELD_REMIND_MS));
      }
      if (outcome.code === "payout_reversed") return stopped(bill, "returned");
      const failed = bill.tries.filter((t) => {
        const o = attemptOutcome(t.status, t.failureCode);
        return o.kind === "failed" && o.failure === "transient";
      });
      const next = afterFailure(outcome.failure, failed.length, failed[0]?.endedAt ?? last.endedAt);
      if (next.kind === "retry") return until(next.at);
      return stopped(bill, outcome.failure === "refused" ? "bank_refused" : "bank_error");
    }
    // A payment that is out or settled is not an ended try.
    case "pending":
    case "paid":
      return { kind: "wait", at: null };
  }
}

// --- Regular bills (rule 13) ----------------------------------------------------

export const REGULAR_EVERY = ["week", "month"] as const;
export type RegularEvery = (typeof REGULAR_EVERY)[number];
/** A regular makes its bill this many days before it is due. */
export const REGULAR_DAYS_BEFORE = 3;

export interface Regular {
  readonly every: RegularEvery;
  /** Its weekday, or its day of the month, sets the rest. */
  readonly firstDue: LocalDay;
  /** Null: the figure changes, so a person gives it each time. */
  readonly amountMinor: bigint | null;
  /** The latest date already dealt with. */
  readonly doneThrough: LocalDay | null;
  /** The date a figure was last asked for, and the day it was asked. */
  readonly figureDue: LocalDay | null;
  readonly remindedOn: LocalDay | null;
}

/** Checks a regular bill set up on the day `today`; the bill's own facts are checked as a bill. */
export function regularStart(firstDue: LocalDay, today: LocalDay): LocalDay {
  if (firstDue < today) throw new InvalidSupplierError("firstDue", "can't be in the past");
  return firstDue;
}

/** The next date a regular has a bill for. */
export function regularNext(r: Pick<Regular, "every" | "firstDue" | "doneThrough">): LocalDay {
  const from = r.doneThrough === null ? r.firstDue : addDays(r.doneThrough, 1);
  const due = nextDue(
    { every: r.every, startsOn: r.firstDue, ends: "never", endsOn: null, endCount: null },
    from,
    0,
  );
  if (due === null) throw new Error("a regular that never ends has a next date");
  return due;
}

export type RegularStep =
  | { readonly kind: "wait"; readonly at: Instant }
  | { readonly kind: "make"; readonly due: LocalDay; readonly amountMinor: bigint }
  /** Ask the people who record bills for this date's figure. */
  | { readonly kind: "remind"; readonly due: LocalDay }
  /** Dates from `due` to `through` passed with no bill; `many` when more than one did. */
  | {
      readonly kind: "missed";
      readonly due: LocalDay;
      readonly through: LocalDay;
      readonly many: boolean;
    };

/**
 * A fixed amount becomes a bill 3 days before it is due. A changing one asks
 * for the figure then, again the day before, and again on the day. Dates that
 * passed, as while the agent was paused, are never caught up: people are told
 * once, and record what is still owed.
 */
export function regularStep(r: Regular, now: Instant): RegularStep {
  const due = regularNext(r);
  const today = lagosDay(now);
  const first = lagosTime(addDays(due, -REGULAR_DAYS_BEFORE), PAY_HOUR);
  if (now < first) return { kind: "wait", at: first };
  if (today > due) {
    const through = addDays(today, -1);
    return { kind: "missed", due, through, many: regularNext({ ...r, doneThrough: due }) < today };
  }
  if (r.amountMinor !== null) return { kind: "make", due, amountMinor: r.amountMinor };
  if (r.figureDue !== due || r.remindedOn === null) return { kind: "remind", due };
  for (const day of [addDays(due, -1), due]) {
    if (r.remindedOn >= day) continue;
    const at = lagosTime(day, PAY_HOUR);
    return now >= at ? { kind: "remind", due } : { kind: "wait", at };
  }
  return { kind: "wait", at: lagosTime(addDays(due, 1), 0) };
}
