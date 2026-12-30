/**
 * The runner that pays repeating payments (unit 47; the 15 rules Michael
 * approved on 18 December). Called from the worker tick each minute.
 *
 * Each date is an ordinary payment on the payments desk, prepared in the
 * name of the owner who proposed the running terms, with a standing
 * approval of the most those terms allow per date. So every limit and check
 * applies (rule 4); a date within the approved amount needs no new yes
 * (rule 3); a bill above its "up to" amount is not paid until an owner allows
 * that one date (rule 5; unit 68, rule 3).
 *
 * One pass over a repeating payment takes small steps, each in its own
 * transaction under the runner's lease, until it has nothing to do now:
 *   - no open date: plan the next one (remind the day before, pay on the
 *     day from 09:00 Lagos time, or end when the schedule is over);
 *   - an upcoming date: pay it on its day, or skip it if its day passed or
 *     newer terms dropped it;
 *   - a date being paid: read its payment and close the date (receipt,
 *     declined, retry or failed), counting failures toward the pause;
 *   - a date waiting to retry: try again when its time comes.
 * A paused, stopped or ended payment only settles a date already out: a
 * payment sent can't be pulled back, and a date not yet paid is skipped
 * (rule 11).
 *
 * The payment itself is made outside those transactions, because the intent
 * engine runs its own. The attempt is written first and the payment keyed
 * by date and attempt, so a crash in between finds the same payment again
 * rather than making a second one.
 */
import {
  PENDING_RECHECK_MS,
  REPEATING_CURRENCY,
  afterAttempt,
  PAY_HOUR,
  PayeeId,
  heldStep,
  lagosTime,
  limitsStopping,
  amountForDate,
  attemptKey,
  attemptOutcome,
  instant,
  isFinalRepeating,
  isPassableLimit,
  mostPerDate,
  nextDue,
  nextRunStep,
  upcomingStep,
  type AgentId,
  type FailureKind,
  type Instant,
  type LocalDay,
  type OwnerPass,
  type PassableLimit,
  type WorkspaceId,
} from "@ase/domain";
import type { SubmitCommand, submitSpendIntent } from "../intents/submit-spend-intent";
import type { Clock, KeyHasher } from "../ports";
import type {
  ClaimedRepeating,
  OpenRun,
  RepeatingRecord,
  RunTerms,
  RunnerStore,
  RunnerTransaction,
} from "./ports";

/** At most this many repeating payments in one tick. */
export const RUNNER_BATCH = 25;
/** The lease on a claimed payment; a crashed tick lets go after this. */
export const RUNNER_LEASE_MS = 60_000;
/** After an error, look again after this long rather than every minute. */
export const RUNNER_ERROR_BACKOFF_MS = 15 * 60_000;
/** Steps in one pass over one payment: closing a date, then planning the next. */
const MAX_STEPS = 6;

/** Failure codes the runner writes itself. */
export const OWNER_GONE = "owner_gone";
export const NO_DESK = "no_desk";
export const DAILY_LIMIT = "daily_limit";

export interface RunnerDeps {
  readonly store: RunnerStore;
  readonly clock: Clock;
  readonly submit: ReturnType<typeof submitSpendIntent>;
  readonly hasher: KeyHasher;
  /**
   * The engine's hard rules for a payment, as if it were asked for at `at`,
   * with nothing written (unit 61): the check three days before, and again
   * while a date is held.
   */
  readonly preview: (command: SubmitCommand, at: Instant) => Promise<readonly CheckSeen[]>;
  /** Told about a payment the runner could not work on, for the log. */
  readonly onError?: (repeatingId: string, error: unknown) => void;
}

export interface RunnerReport {
  readonly looked: number;
  readonly paid: number;
  readonly failed: number;
  readonly reminded: number;
  readonly errors: number;
}

/** A check as the runner reads it: enough to tell a limit from anything else. */
export interface CheckSeen {
  readonly rule: string;
  readonly outcome: string;
  readonly code: string | null;
}

type Step =
  | { readonly kind: "release"; readonly next: Instant | null }
  | { readonly kind: "again" }
  | {
      /** Run the engine's rules outside the runner's transaction, then decide (unit 61). */
      readonly kind: "check";
      readonly reason: "plan" | "due" | "held";
      readonly repeatingId: string;
      readonly runId: string;
      readonly at: Instant;
      readonly command: SubmitCommand;
    }
  | {
      readonly kind: "submit";
      readonly repeatingId: string;
      readonly runId: string;
      readonly attemptNo: number;
      readonly command: SubmitCommand;
    };

interface Tally {
  paid: number;
  failed: number;
  reminded: number;
}

// --- Words for notices -------------------------------------------------------

const MONTHS = [
  "January",
  "February",
  "March",
  "April",
  "May",
  "June",
  "July",
  "August",
  "September",
  "October",
  "November",
  "December",
] as const;

/** "20 December 2026". */
export function dayWords(day: LocalDay): string {
  const [y, m, d] = day.split("-").map(Number) as [number, number, number];
  return `${d} ${MONTHS[m - 1]} ${y}`;
}

/** "₦12,500.00", from kobo. */
export function nairaWords(minor: bigint): string {
  const whole = (minor / 100n).toString().replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  const kobo = (minor % 100n).toString().padStart(2, "0");
  return `₦${whole}.${kobo}`;
}

const title = (label: string, rest: string) => `${label} ${rest}`.slice(0, 200);

// --- The runner ----------------------------------------------------------------

export function runRepeating(deps: RunnerDeps) {
  return async (): Promise<RunnerReport> => {
    const claimed = await deps.store.claim(RUNNER_BATCH, RUNNER_LEASE_MS, deps.clock.now());
    const tally: Tally = { paid: 0, failed: 0, reminded: 0 };
    let errors = 0;
    for (const c of claimed) {
      try {
        await runOne(deps, c, tally);
      } catch (error) {
        errors += 1;
        deps.onError?.(c.id, error);
        try {
          const later = instant(deps.clock.now() + RUNNER_ERROR_BACKOFF_MS);
          await deps.store.inWorkspace(c.workspaceId, (tx) =>
            tx.release(c.id, later, c.seenNextRunAt),
          );
        } catch {
          // The lease runs out on its own; the next tick tries again.
        }
      }
    }
    return { looked: claimed.length, ...tally, errors };
  };
}

async function runOne(deps: RunnerDeps, c: ClaimedRepeating, tally: Tally): Promise<void> {
  for (let n = 0; n < MAX_STEPS; n += 1) {
    let step = await deps.store.inWorkspace(c.workspaceId, (tx) => stepOnce(deps, tx, c, tally));
    if (step.kind === "check") {
      const checked = step;
      const seen = await deps.preview(checked.command, checked.at);
      step = await deps.store.inWorkspace(c.workspaceId, (tx) =>
        afterCheck(deps, tx, c.workspaceId, checked, seen, tally),
      );
    }
    if (step.kind === "release") {
      const next = step.next;
      await deps.store.inWorkspace(c.workspaceId, (tx) => tx.release(c.id, next, c.seenNextRunAt));
      return;
    }
    if (step.kind === "submit") await submitAttempt(deps, c.workspaceId, step, tally);
  }
  // Still busy after the steps allowed: carry on next tick.
  await deps.store.inWorkspace(c.workspaceId, (tx) =>
    tx.release(c.id, deps.clock.now(), c.seenNextRunAt),
  );
}

async function stepOnce(
  deps: RunnerDeps,
  tx: RunnerTransaction,
  c: ClaimedRepeating,
  tally: Tally,
): Promise<Step> {
  const now = deps.clock.now();
  const rec = await tx.find(c.id, true);
  if (rec === null) return { kind: "release", next: null };
  const active = rec.status === "active";
  const open = await tx.openRun(c.id);

  if (open !== null) {
    switch (open.state) {
      case "paying":
        return closeAttempt(deps, tx, c.workspaceId, rec, open, now, tally);
      case "held":
        return heldDate(deps, tx, c.workspaceId, rec, open, now, tally);
      case "retry_wait":
        if (!active) return skip(tx, open);
        if (open.nextAttemptAt !== null && now < open.nextAttemptAt) {
          return { kind: "release", next: open.nextAttemptAt };
        }
        return startAttempt(deps, tx, c.workspaceId, rec, open, now, tally);
      case "upcoming": {
        if (!active || rec.current === null) return skip(tx, open);
        // Newer terms may have dropped this date (rule 3: a change runs only once approved).
        if (open.terms.id !== rec.current.id) {
          const due = nextDue(rec.current, open.dueOn, rec.paidCount);
          if (due !== open.dueOn) return skip(tx, open);
        }
        const step = upcomingStep(open.dueOn, now, open.remindedAt !== null);
        if (step.kind === "skip") return skip(tx, open);
        if (step.kind === "wait") return { kind: "release", next: step.at };
        if (step.kind === "remind") return remind(tx, rec, open, now, tally);
        const amount = await amountNow(tx, rec, open);
        if (open.attempts > 0 || passCovers(open, amount)) {
          return startAttempt(deps, tx, c.workspaceId, rec, open, now, tally);
        }
        // On its day, look first: a date an owner can pass waits without a
        // blocked payment on the record (unit 61, rule 3).
        const desk = await tx.desk();
        if (desk === null) return startAttempt(deps, tx, c.workspaceId, rec, open, now, tally);
        return {
          kind: "check",
          reason: "due",
          repeatingId: rec.id,
          runId: open.id,
          at: now,
          command: command(
            deps,
            c.workspaceId,
            rec,
            open.terms,
            desk,
            open.dueOn,
            1,
            amount,
            passFor(open, amount),
          ),
        };
      }
    }
  }

  if (!active || rec.current === null) return { kind: "release", next: null };
  const terms = rec.current;
  const next = nextRunStep(terms, rec.paidCount, await tx.lastDue(c.id), now);
  switch (next.kind) {
    case "end":
      await tx.setStatus(c.id, "ended", null);
      await tx.notify(
        c.id,
        title(rec.label, "has ended"),
        "Its schedule is over, so no more payments will go out.",
      );
      return { kind: "release", next: null };
    case "wait":
      return { kind: "release", next: next.at };
    case "plan": {
      const amount = amountForDate(terms, await tx.dateAmount(c.id, next.due));
      const runId = await tx.addRun({
        repeatingId: c.id,
        termsId: terms.id,
        dueOn: next.due,
        amountMinor: amount.amountMinor,
      });
      // Three days before: would the limits as they stand stop it? (unit 61, rule 1)
      const desk = await tx.desk();
      if (desk === null) return { kind: "again" };
      const runTerms = (await tx.openRun(c.id))?.terms;
      if (runTerms === undefined) return { kind: "again" };
      return {
        kind: "check",
        reason: "plan",
        repeatingId: c.id,
        runId,
        at: lagosTime(next.due, PAY_HOUR),
        command: command(
          deps,
          c.workspaceId,
          rec,
          runTerms,
          desk,
          next.due,
          1,
          amount.amountMinor,
          null,
        ),
      };
    }
  }
}

/** The reminder the day before (rule 6). */
async function remind(
  tx: RunnerTransaction,
  rec: RepeatingRecord,
  open: OpenRun,
  now: Instant,
  tally: Tally,
): Promise<Step> {
  const amount = amountForDate(open.terms, await tx.dateAmount(rec.id, open.dueOn));
  await tx.updateRun(open.id, { state: "upcoming", remindedAt: now });
  tally.reminded += 1;
  const stopped = open.limitsStopping.filter((l) => !(open.pass?.rules.includes(l) ?? false));
  await tx.notify(
    rec.id,
    title(rec.label, "pays tomorrow"),
    `${nairaWords(amount.amountMinor)} goes out on ${dayWords(open.dueOn)}` +
      (stopped.length > 0
        ? `, but ${limitWords(stopped)} would stop it. ${CAN_PASS}`
        : amount.overCeiling
          ? ", above the amount you approved, so it is not paid until an owner allows that one payment."
          : ". Pause it before then to skip this date."),
  );
  return { kind: "again" };
}

/** What an owner can do about a limit (unit 61, rules 4 and 5). */
const CAN_PASS =
  "An owner can approve this one date past it on the repeating payments screen, or raise the limit on the rules screen.";

const LIMIT_WORDS: Record<PassableLimit, string> = {
  single_payment_cap: "the one-payment limit",
  period_budget: "the budget",
  velocity: "the number of payments allowed in an hour",
  time_window: "the allowed hours",
  approval_threshold: "the amount you approved",
};

/** "the one-payment limit and the budget". */
export function limitWords(limits: readonly PassableLimit[]): string {
  const words = limits.map((l) => LIMIT_WORDS[l]);
  if (words.length <= 1) return words[0] ?? "a limit";
  return `${words.slice(0, -1).join(", ")} and ${words.at(-1) ?? ""}`;
}

/** Why a date can't go out, when no owner can pass it. */
const STOP_WORDS: Readonly<Record<string, string>> = {
  payee_not_allowed: "its payee isn't allowed by your rules",
  rail_not_in_mandate: "its payee isn't allowed by your rules",
  payee_cooling_off: "its payee is still in its waiting period",
  agent_paused: "the payments desk is paused",
  mandate_inactive: "there are no rules in force for naira payments",
};

function stopWords(checks: readonly CheckSeen[]): string {
  const code = checks.find((c) => c.outcome === "block" && !isPassableLimit(c.rule))?.code;
  return (code === undefined || code === null ? undefined : STOP_WORDS[code]) ?? "your rules";
}

/** What this date pays as things stand: a person may still set a bill's amount. */
const amountNow = async (
  tx: RunnerTransaction,
  rec: RepeatingRecord,
  open: OpenRun,
): Promise<bigint> =>
  amountForDate(open.terms, await tx.dateAmount(rec.id, open.dueOn)).amountMinor;

/** An owner's yes, if it covers this amount: a higher one was never agreed to. */
const passFor = (open: OpenRun, amountMinor: bigint): OwnerPass | null =>
  open.pass !== null && amountMinor <= open.pass.upToMinor
    ? { rules: open.pass.rules, by: open.pass.by }
    : null;

/** Was every limit that stops this date passed by an owner, for this amount? */
const passCovers = (open: OpenRun, amountMinor: bigint): boolean => {
  const pass = passFor(open, amountMinor);
  return (
    pass !== null &&
    open.limitsStopping.length > 0 &&
    open.limitsStopping.every((l) => pass.rules.includes(l))
  );
};

/** A held date (unit 61, rules 3 to 6). */
async function heldDate(
  deps: RunnerDeps,
  tx: RunnerTransaction,
  ws: WorkspaceId,
  rec: RepeatingRecord,
  open: OpenRun,
  now: Instant,
  tally: Tally,
): Promise<Step> {
  if (rec.status !== "active") return skip(tx, open);
  const amount = await amountNow(tx, rec, open);
  if (passCovers(open, amount)) return startAttempt(deps, tx, ws, rec, open, now, tally);
  const since = open.heldSince ?? now;
  const step = heldStep(since, open.heldNoticeAt ?? since, now);
  switch (step.kind) {
    case "wait":
      return { kind: "release", next: step.at };
    case "decline":
      // Not a failure: nobody said yes in time (rule 6).
      await tx.updateRun(open.id, { state: "declined" });
      await tx.notify(
        rec.id,
        title(rec.label, "was not paid"),
        `The ${dayWords(open.dueOn)} payment waited 72 hours for an owner's yes and was declined. ` +
          "It doesn't count as a failure, and the next date is not changed.",
      );
      return { kind: "again" };
    case "recheck": {
      // Maybe someone raised the limit (rule 5): look again before reminding.
      const desk = await tx.desk();
      if (desk === null) return failDate(tx, rec, open, "refused", NO_DESK, now, tally);
      return {
        kind: "check",
        reason: "held",
        repeatingId: rec.id,
        runId: open.id,
        at: now,
        command: command(
          deps,
          ws,
          rec,
          open.terms,
          desk,
          open.dueOn,
          open.attempts,
          amount,
          passFor(open, amount),
        ),
      };
    }
  }
}

/** After the engine's rules were run with nothing written (unit 61). */
async function afterCheck(
  deps: RunnerDeps,
  tx: RunnerTransaction,
  ws: WorkspaceId,
  step: Extract<Step, { kind: "check" }>,
  seen: readonly CheckSeen[],
  tally: Tally,
): Promise<Step> {
  const now = deps.clock.now();
  const rec = await tx.find(step.repeatingId, true);
  const open = rec === null ? null : await tx.openRun(rec.id);
  if (rec === null || open === null || open.id !== step.runId) return { kind: "again" };
  const { passable, other } = limitsStopping(seen);

  if (step.reason === "plan") {
    if (passable.length > 0)
      await tx.updateRun(open.id, { state: open.state, limitsStopping: passable });
    if (other) {
      await tx.notify(
        rec.id,
        title(rec.label, "may not go out"),
        `As things stand, the ${dayWords(open.dueOn)} payment would be stopped because ${stopWords(seen)}.`,
      );
    } else if (passable.length > 0) {
      await tx.notify(
        rec.id,
        title(rec.label, "may be stopped by a limit"),
        `As things stand, ${limitWords(passable)} would stop the ${dayWords(open.dueOn)} payment. ${CAN_PASS}`,
      );
    }
    return { kind: "again" };
  }

  if (step.reason === "due") {
    if (open.state !== "upcoming" || rec.status !== "active") return { kind: "again" };
    // Anything an owner can't pass is left to the engine, so its refusal is on the record.
    if (other || passable.length === 0) return startAttempt(deps, tx, ws, rec, open, now, tally);
    await tx.updateRun(open.id, {
      state: "held",
      heldSince: now,
      heldNoticeAt: now,
      limitsStopping: passable,
    });
    await tx.notify(
      rec.id,
      title(rec.label, "is waiting for an owner"),
      `${limitWords(passable)} stops the ${dayWords(open.dueOn)} payment, so nothing is paid and it waits. ${CAN_PASS} ` +
        "With no answer in 72 hours, it is declined.",
    );
    return { kind: "again" };
  }

  // A held date, looked at again.
  if (open.state !== "held" || rec.status !== "active") return { kind: "again" };
  if (other)
    return failDate(tx, rec, open, "refused", "blocked", open.firstAttemptAt ?? now, tally);
  if (passable.length === 0) return startAttempt(deps, tx, ws, rec, open, now, tally);
  await tx.updateRun(open.id, { state: "held", heldNoticeAt: now, limitsStopping: passable });
  await tx.notify(
    rec.id,
    title(rec.label, "is waiting for an owner"),
    `${limitWords(passable)} still stops the ${dayWords(open.dueOn)} payment. ${CAN_PASS} ` +
      "With no answer, it is declined 72 hours after it began waiting.",
  );
  return { kind: "again" };
}

async function skip(tx: RunnerTransaction, open: OpenRun): Promise<Step> {
  await tx.updateRun(open.id, { state: "skipped", nextAttemptAt: null });
  return { kind: "again" };
}

/** Starts the next attempt at a date, or ends the date if it can't be made. */
async function startAttempt(
  deps: RunnerDeps,
  tx: RunnerTransaction,
  ws: WorkspaceId,
  rec: RepeatingRecord,
  open: OpenRun,
  now: Instant,
  tally: Tally,
): Promise<Step> {
  // A date keeps the terms it was planned under, even once newer ones are approved.
  const terms = open.terms;
  const attemptNo = open.attempts + 1;
  const firstAttemptAt = open.firstAttemptAt ?? now;
  const owner = await tx.answerer(terms.proposedBy);
  if (owner === null || owner.role !== "owner") {
    return failDate(tx, rec, open, "refused", OWNER_GONE, firstAttemptAt, tally);
  }
  const desk = await tx.desk();
  if (desk === null) return failDate(tx, rec, open, "refused", NO_DESK, firstAttemptAt, tally);
  // A person may set a bill's amount for this date up to the moment it pays.
  const amount = await amountNow(tx, rec, open);
  await tx.updateRun(open.id, {
    state: "paying",
    amountMinor: amount,
    attempts: attemptNo,
    firstAttemptAt,
    nextAttemptAt: null,
  });
  await tx.addAttempt(open.id, attemptNo);
  return {
    kind: "submit",
    repeatingId: rec.id,
    runId: open.id,
    attemptNo,
    command: command(
      deps,
      ws,
      rec,
      terms,
      desk,
      open.dueOn,
      attemptNo,
      amount,
      passFor(open, amount),
    ),
  };
}

function command(
  deps: RunnerDeps,
  ws: WorkspaceId,
  rec: RepeatingRecord,
  terms: RunTerms,
  desk: AgentId,
  dueOn: LocalDay,
  attemptNo: number,
  amountMinor: bigint,
  ownerPass: OwnerPass | null,
): SubmitCommand {
  const idempotencyKey = attemptKey(rec.id, dueOn, attemptNo);
  return {
    agent: { agentId: desk, workspaceId: ws },
    idempotencyKey,
    requestHash: deps.hasher.sha256Hex(
      JSON.stringify({
        key: idempotencyKey,
        rail: terms.rail,
        payeeId: terms.payeeId,
        amountMinor: amountMinor.toString(),
        currency: REPEATING_CURRENCY,
      }),
    ),
    rail: terms.rail,
    amountMinor,
    currency: REPEATING_CURRENCY,
    merchant: null,
    payeeId: terms.payeeId,
    task: `The repeating payment "${rec.label}" for ${dayWords(dueOn)}.`,
    reason: `A repeating payment a person set up and approved; this is its ${dayWords(dueOn)} date.`,
    preparedBy: terms.proposedBy,
    authorised: {
      payTo: { payeeId: PayeeId(terms.payeeId) },
      upToMinor: mostPerDate(terms),
      ...(ownerPass === null ? {} : { ownerPass }),
      ...(terms.payeeConfirmedBy === null ? {} : { payeeConfirmedBy: terms.payeeConfirmedBy }),
    },
  };
}

async function submitAttempt(
  deps: RunnerDeps,
  workspaceId: WorkspaceId,
  step: Extract<Step, { kind: "submit" }>,
  tally: Tally,
): Promise<void> {
  const result = await deps.submit(step.command);
  switch (result.kind) {
    case "created":
    case "replayed":
    case "evaluating":
      await deps.store.inWorkspace(workspaceId, (tx) =>
        tx.linkAttempt(step.runId, step.attemptNo, result.intent.id),
      );
      return;
    case "daily_limit":
      // A sandbox's daily number of payments: no payment was made, so try again later.
      await deps.store.inWorkspace(workspaceId, async (tx) => {
        const rec = await tx.find(step.repeatingId, true);
        const open = rec === null ? null : await tx.openRun(rec.id);
        if (rec === null || open === null || open.id !== step.runId) return;
        await afterFailedAttempt(tx, rec, open, "transient", DAILY_LIMIT, deps.clock.now(), tally);
      });
      return;
    case "key_reused":
    case "key_limit":
      // The key is the runner's own and the desk has no key limits: a bug.
      throw new Error(`repeating payment attempt refused: ${result.kind}`);
  }
}

/** Reads the payment of a date being paid and closes the date if it is over. */
async function closeAttempt(
  deps: RunnerDeps,
  tx: RunnerTransaction,
  ws: WorkspaceId,
  rec: RepeatingRecord,
  open: OpenRun,
  now: Instant,
  tally: Tally,
): Promise<Step> {
  if (open.lastIntent === null) {
    // Asked, but the answer was never written down: find the same payment by its key.
    const desk = await tx.desk();
    const key = attemptKey(rec.id, open.dueOn, open.attempts);
    const found = desk === null ? null : await tx.intentByKey(desk, key);
    if (found !== null) {
      await tx.linkAttempt(open.id, open.attempts, found);
      return { kind: "again" };
    }
    if (rec.status !== "active" || desk === null || open.amountMinor === null) {
      return skip(tx, open);
    }
    return {
      kind: "submit",
      repeatingId: rec.id,
      runId: open.id,
      attemptNo: open.attempts,
      command: command(
        deps,
        ws,
        rec,
        open.terms,
        desk,
        open.dueOn,
        open.attempts,
        open.amountMinor,
        passFor(open, open.amountMinor),
      ),
    };
  }
  const outcome = attemptOutcome(open.lastIntent.status, open.lastIntent.failureCode);
  switch (outcome.kind) {
    case "pending":
      // A payment moving wakes the runner sooner (0043); this is the fallback.
      return { kind: "release", next: instant(now + PENDING_RECHECK_MS) };
    case "paid": {
      await tx.updateRun(open.id, { state: "paid" });
      // A stopped payment keeps its failure count; only payments made may still move.
      const failures = isFinalRepeating(rec.status) ? rec.failuresInRow : 0;
      await tx.setCounters(rec.id, rec.paidCount + 1, failures);
      tally.paid += 1;
      await tx.notify(
        rec.id,
        title(rec.label, "is paid"),
        `${nairaWords(open.amountMinor ?? 0n)} went out for ${dayWords(open.dueOn)}.`,
      );
      return { kind: "again" };
    }
    case "declined":
      // A person said no, or the approval ran out: not counted as a failure.
      await tx.updateRun(open.id, { state: "declined" });
      await tx.notify(
        rec.id,
        title(rec.label, "was not paid"),
        `The ${dayWords(open.dueOn)} payment was declined or not approved in time, ` +
          "so it was skipped. The next date is not changed.",
      );
      return { kind: "again" };
    case "failed": {
      // A limit an owner can pass stopped it: it waits for one (unit 61, rule 3).
      const stopping = limitsStopping(open.lastIntent.checks);
      if (
        outcome.code === "blocked" &&
        rec.status === "active" &&
        stopping.passable.length > 0 &&
        !stopping.other
      ) {
        await tx.updateRun(open.id, {
          state: "held",
          heldSince: open.heldSince ?? now,
          heldNoticeAt: now,
          limitsStopping: stopping.passable,
        });
        await tx.notify(
          rec.id,
          title(rec.label, "is waiting for an owner"),
          `${limitWords(stopping.passable)} stopped the ${dayWords(open.dueOn)} payment, so it waits. ${CAN_PASS} ` +
            "With no answer in 72 hours, it is declined.",
        );
        return { kind: "again" };
      }
      return afterFailedAttempt(tx, rec, open, outcome.failure, outcome.code, now, tally);
    }
  }
}

/** A failed attempt: retry a bank or network error, or end the date (rules 7 and 9). */
async function afterFailedAttempt(
  tx: RunnerTransaction,
  rec: RepeatingRecord,
  open: OpenRun,
  failure: FailureKind,
  code: string,
  now: Instant,
  tally: Tally,
): Promise<Step> {
  // Once paused or stopped, a failed date is not tried again (rule 11).
  const kind: FailureKind = rec.status === "active" ? failure : "refused";
  const first = open.firstAttemptAt ?? now;
  const next = afterAttempt(kind, open.attempts, first, rec.failuresInRow);
  if (next.kind === "retry") {
    await tx.updateRun(open.id, { state: "retry_wait", nextAttemptAt: next.at });
    return { kind: "release", next: next.at };
  }
  return failDate(tx, rec, open, kind, code, first, tally, next);
}

async function failDate(
  tx: RunnerTransaction,
  rec: RepeatingRecord,
  open: OpenRun,
  failure: FailureKind,
  code: string,
  firstAttemptAt: Instant,
  tally: Tally,
  decided?: ReturnType<typeof afterAttempt>,
): Promise<Step> {
  const after =
    decided ?? afterAttempt(failure, Math.max(open.attempts, 1), firstAttemptAt, rec.failuresInRow);
  if (after.kind !== "give_up") throw new Error("a date ends only when its tries are over");
  await tx.updateRun(open.id, { state: "failed", failureCode: code, nextAttemptAt: null });
  tally.failed += 1;
  const counts = rec.status === "active";
  if (counts) await tx.setCounters(rec.id, rec.paidCount, after.failuresInRow);
  await tx.notify(
    rec.id,
    title(rec.label, "was not paid"),
    `The ${dayWords(open.dueOn)} payment did not go through (${failureWords(code)}). ` +
      "It will not be added to the next date.",
  );
  if (counts && after.pause) {
    await tx.setStatus(rec.id, "paused", "failures");
    await tx.notify(
      rec.id,
      title(rec.label, "is paused"),
      "Three dates in a row did not go through, so it is paused. Check the payee and resume it when ready.",
    );
  }
  return { kind: "again" };
}

function failureWords(code: string): string {
  switch (code) {
    case OWNER_GONE:
      return "the owner who set it up is no longer an owner";
    case NO_DESK:
      return "the workspace has no payments desk";
    case DAILY_LIMIT:
      return "the sandbox reached its payments for the day";
    case "blocked":
      return "your rules stopped it";
    case "payout_refused":
      return "the bank refused it";
    case "payee_missing":
      return "the payee is no longer there";
    default:
      return "a bank or network error, after trying again";
  }
}
