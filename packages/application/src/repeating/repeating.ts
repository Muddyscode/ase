/**
 * Repeating payments: setting one up, approving it, changing it, and
 * pausing, resuming or stopping it (the 15 rules Michael approved on
 * 18 December; migration 0042). The runner that pays each date is a later
 * unit; nothing here moves money.
 *
 *   listRepeating      every repeating payment, for anyone who sees the money
 *   getRepeating       one, with its next date
 *   setUpRepeating     an owner sets one up (rule 12)
 *   answerRepeating    approve or decline terms above the owner's own line
 *   changeRepeating    new terms: approved again unless the owner's line covers them (rule 3)
 *   setDateAmount      the amount for one date of a bill that varies (rule 5)
 *   pauseRepeating     owner or approver (rule 11)
 *   resumeRepeating    owner or approver; a bank change pause needs a confirmation (rule 10)
 *   stopRepeating      owner or approver (rule 11)
 *
 * "The owner's own line" is the payments desk's naira approval threshold:
 * where a one-off payment the owner prepared would need someone else. At or
 * below it the owner's setup is the approval; above it the same people and
 * steps as a one-off payment of the most one date can cost approve it
 * (policy/approval: checkAnswer).
 */
import {
  amountForDate,
  canMoveRepeating,
  checkAnswer,
  dueOn,
  firstIndexOnOrAfter,
  isFinalRepeating,
  isLocalDay,
  lagosDay,
  mostPerDate,
  needsSetupApproval,
  nextDue,
  repeatingTerms,
  resumeNeedsConfirmation,
  termsChanged,
  FRESH_SIGN_IN_WINDOW_MS,
  REPEATING_LABEL_MAX,
  type AnswerRefusal,
  type ApprovalAnswer,
  type Instant,
  type LocalDay,
  type RepeatingStatus,
  type RepeatingTerms,
} from "@ase/domain";
import type { SessionTimes } from "../approvals/approvals";
import type { Member } from "../member/ports";
import type { Clock } from "../ports";
import type {
  DateAmount,
  LimitCheck,
  PayeeConfirmation,
  RepeatingPayee,
  RepeatingRecord,
  RepeatingStore,
  RepeatingTransaction,
} from "./ports";

export interface RepeatingDeps {
  readonly store: RepeatingStore;
  readonly clock: Clock;
}

/** Everyone who sees the money reads them: not developers. */
const sees = (m: Member) => m.role !== "developer";
const isOwner = (m: Member) => m.role === "owner";
/** Rule 11: the owner or a trusted approver pauses, resumes and stops. */
const controls = (m: Member) => m.role === "owner" || m.role === "approver";

/** A repeating payment with what the screen needs about its next date. */
export interface RepeatingView {
  readonly record: RepeatingRecord;
  /** The next date it pays, or null when it has none (ended, stopped, waiting). */
  readonly nextDueOn: LocalDay | null;
  /** For a bill that varies: what the next date will pay, and whether it waits. */
  readonly nextAmountMinor: bigint | null;
  readonly nextOverCeiling: boolean;
  /** Amounts people set for coming dates (rule 5). */
  readonly dateAmounts: readonly DateAmount[];
  /** The open date a limit stops, if any (unit 61). */
  readonly limitCheck: LimitCheck | null;
}

async function view(
  tx: RepeatingTransaction,
  record: RepeatingRecord,
  today: LocalDay,
): Promise<RepeatingView> {
  const terms = record.current;
  const runs = record.status === "active" || record.status === "paused";
  const nextDueOn = terms !== null && runs ? nextDue(terms, today, record.paidCount) : null;
  const dateAmounts = terms === null ? [] : await tx.dateAmounts(record.id, today);
  let nextAmountMinor: bigint | null = null;
  let nextOverCeiling = false;
  if (terms !== null && nextDueOn !== null) {
    const set = dateAmounts.find((d) => d.dueOn === nextDueOn)?.amountMinor ?? null;
    const amount = amountForDate(terms, terms.amountKind === "up_to" ? set : null);
    nextAmountMinor = amount.amountMinor;
    nextOverCeiling = amount.overCeiling;
  }
  const limitCheck = runs ? await tx.limitCheck(record.id) : null;
  return { record, nextDueOn, nextAmountMinor, nextOverCeiling, dateAmounts, limitCheck };
}

export type ListRepeatingOutcome =
  | { readonly kind: "listed"; readonly items: readonly RepeatingView[] }
  | { readonly kind: "forbidden" };

export function listRepeating(deps: RepeatingDeps) {
  return async (member: Member): Promise<ListRepeatingOutcome> => {
    if (!sees(member)) return { kind: "forbidden" };
    const today = lagosDay(deps.clock.now());
    return deps.store.inWorkspace(member.workspaceId, async (tx) => {
      const items: RepeatingView[] = [];
      for (const r of await tx.list()) items.push(await view(tx, r, today));
      return { kind: "listed", items } as const;
    });
  };
}

export type GetRepeatingOutcome =
  | { readonly kind: "found"; readonly item: RepeatingView }
  | { readonly kind: "not_found" }
  | { readonly kind: "forbidden" };

export function getRepeating(deps: RepeatingDeps) {
  return async (member: Member, id: string): Promise<GetRepeatingOutcome> => {
    if (!sees(member)) return { kind: "forbidden" };
    const today = lagosDay(deps.clock.now());
    return deps.store.inWorkspace(member.workspaceId, async (tx) => {
      const r = await tx.find(id);
      return r === null
        ? ({ kind: "not_found" } as const)
        : ({ kind: "found", item: await view(tx, r, today) } as const);
    });
  };
}

/** Why a payee can't take a repeating payment. */
export type PayeeProblem = "payee_not_found" | "payee_disabled" | "payee_wrong_kind";

async function checkPayee(
  tx: RepeatingTransaction,
  terms: RepeatingTerms,
): Promise<RepeatingPayee | PayeeProblem> {
  const payee = await tx.payee(terms.payeeId);
  if (payee === null) return "payee_not_found";
  if (payee.status === "disabled") return "payee_disabled";
  const wanted = terms.rail === "transfer" ? "bank_account" : "biller";
  return payee.kind === wanted ? payee : "payee_wrong_kind";
}

/** Why the owner's yes to the bank's name was not taken. */
export type ConfirmProblem =
  /** Not the name the bank gave: it changed, or the screen is old. */
  | "payee_name_differs"
  /** A biller has no bank name, and changed bank details always wait (rule 13). */
  | "payee_must_wait"
  | "confirm_fresh_sign_in";

/** The bank's name as the owner read it, and their sign-in (unit 68, rule 2). */
export interface ConfirmInput {
  readonly name: string;
  readonly session: SessionTimes;
}

/**
 * Unit 68, rule 2: an authorised bill skips a new payee's waiting time once
 * the owner says the bank's name is who they mean to pay, having signed in
 * within the last 15 minutes. Without that yes the payee waits as before.
 */
function confirmPayee(
  payee: RepeatingPayee,
  input: ConfirmInput | null,
  by: string,
  now: Instant,
): PayeeConfirmation | ConfirmProblem | null {
  if (input === null) return null;
  if (payee.verifiedName === null || payee.replacesAnother) return "payee_must_wait";
  if (input.name !== payee.verifiedName) return "payee_name_differs";
  const at = input.session.signedInAt;
  if (at === null || at > now || now - at > FRESH_SIGN_IN_WINDOW_MS) return "confirm_fresh_sign_in";
  return { name: payee.verifiedName, by, signedInAt: at };
}

/** Thrown when the desk is missing: every workspace gets one (migration 0028). */
class NoDeskError extends Error {
  constructor() {
    super("workspace has no payments desk mandate in naira");
  }
}

async function ownersLine(tx: RepeatingTransaction): Promise<bigint> {
  const line = await tx.deskThreshold();
  if (line === null) throw new NoDeskError();
  return line;
}

export type SetUpOutcome =
  | { readonly kind: "forbidden" }
  | { readonly kind: "bad_label" }
  | { readonly kind: PayeeProblem | ConfirmProblem }
  /** `approved`: the owner's own line covers it, so it is active now. */
  | { readonly kind: "created"; readonly item: RepeatingView; readonly approved: boolean };

export function setUpRepeating(deps: RepeatingDeps) {
  return async (
    member: Member,
    input: { label: string; terms: RepeatingTerms; confirm?: ConfirmInput | null },
  ): Promise<SetUpOutcome> => {
    if (!isOwner(member)) return { kind: "forbidden" };
    const label = input.label.trim();
    if (label.length < 1 || label.length > REPEATING_LABEL_MAX) return { kind: "bad_label" };
    const now = deps.clock.now();
    const today = lagosDay(now);
    // Throws InvalidRepeatingError, which the edge turns into a 422.
    const terms = repeatingTerms(input.terms, today);
    return deps.store.inWorkspace(member.workspaceId, async (tx) => {
      const payee = await checkPayee(tx, terms);
      if (typeof payee === "string") return { kind: payee } as const;
      const payeeConfirmed = confirmPayee(payee, input.confirm ?? null, member.userId, now);
      if (typeof payeeConfirmed === "string") return { kind: payeeConfirmed } as const;
      const approved = !needsSetupApproval(terms, await ownersLine(tx));
      const id = await tx.create({
        label,
        createdBy: member.userId,
        terms,
        approved,
        payeeConfirmed,
      });
      const record = await tx.find(id);
      if (record === null) throw new Error("repeating payment vanished after insert");
      return { kind: "created", item: await view(tx, record, today), approved } as const;
    });
  };
}

export type AnswerRepeatingOutcome =
  | { readonly kind: "forbidden" }
  | { readonly kind: "not_found" }
  | { readonly kind: "nothing_waiting" }
  | { readonly kind: "refused"; readonly why: AnswerRefusal }
  | { readonly kind: "awaiting_second"; readonly item: RepeatingView }
  | { readonly kind: "approved"; readonly item: RepeatingView }
  | { readonly kind: "declined"; readonly item: RepeatingView };

/**
 * Approve or decline the version that waits. The same people and steps as
 * a one-off payment of the most one date can cost; the person who set it up
 * can't approve it (rule 7).
 */
export function answerRepeating(deps: RepeatingDeps) {
  return async (
    member: Member,
    id: string,
    answer: ApprovalAnswer,
    session: SessionTimes,
  ): Promise<AnswerRepeatingOutcome> => {
    if (!controls(member)) return { kind: "forbidden" };
    const now = deps.clock.now();
    const today = lagosDay(now);
    return deps.store.inWorkspace(member.workspaceId, async (tx) => {
      const record = await tx.find(id, true);
      if (record === null) return { kind: "not_found" } as const;
      const pending = record.pending;
      if (pending === null || isFinalRepeating(record.status)) {
        return { kind: "nothing_waiting" } as const;
      }
      const me = await tx.answerer(member.userId);
      if (me === null) return { kind: "forbidden" } as const;
      const check = checkAnswer({
        payment: {
          nairaMinor: mostPerDate(pending),
          preparedBy: pending.proposedBy,
          answers: pending.answers,
        },
        answerer: me,
        answer,
        singleApproverMaxMinor: await tx.singleApproverMax(),
        signedInAt: session.signedInAt,
        now,
      });
      if (check.kind === "refused") return check;
      await tx.addAnswer({ termsId: pending.id, userId: member.userId, step: check.step, answer });

      if (answer === "decline") {
        await tx.setTermsState(pending.id, "declined");
        // A first setup that is declined ends; a declined change leaves the
        // approved terms running.
        if (record.status === "awaiting_approval") await tx.setStatus(id, "declined", null);
        return { kind: "declined", item: await reread(tx, id, today) } as const;
      }
      if (!check.completes) {
        return { kind: "awaiting_second", item: await reread(tx, id, today) } as const;
      }
      await approve(tx, record, pending.id);
      return { kind: "approved", item: await reread(tx, id, today) } as const;
    });
  };
}

async function approve(tx: RepeatingTransaction, record: RepeatingRecord, termsId: string) {
  if (record.current !== null) await tx.setTermsState(record.current.id, "replaced");
  await tx.setTermsState(termsId, "approved");
  if (record.status === "awaiting_approval") await tx.setStatus(record.id, "active", null);
}

async function reread(tx: RepeatingTransaction, id: string, today: LocalDay) {
  const r = await tx.find(id);
  if (r === null) throw new Error("repeating payment vanished");
  return view(tx, r, today);
}

export type ChangeOutcome =
  | { readonly kind: "forbidden" }
  | { readonly kind: "not_found" }
  | { readonly kind: "ended"; readonly status: RepeatingStatus }
  /** A version already waits: answer it, or stop and start again. */
  | { readonly kind: "already_waiting" }
  | { readonly kind: "no_change" }
  | { readonly kind: PayeeProblem | ConfirmProblem }
  | { readonly kind: "changed"; readonly item: RepeatingView; readonly approved: boolean };

/**
 * Rule 3: any change to what, whom or when is a new version. At or below
 * the owner's line it takes over at once; above it, it waits for approval
 * while the approved terms keep running. A yes to the bank's name belongs to
 * the version it was given for, so new terms ask for it again.
 */
export function changeRepeating(deps: RepeatingDeps) {
  return async (
    member: Member,
    id: string,
    input: RepeatingTerms,
    confirm: ConfirmInput | null = null,
  ): Promise<ChangeOutcome> => {
    if (!isOwner(member)) return { kind: "forbidden" };
    const now = deps.clock.now();
    const today = lagosDay(now);
    const terms = repeatingTerms(input, today);
    return deps.store.inWorkspace(member.workspaceId, async (tx) => {
      const record = await tx.find(id, true);
      if (record === null) return { kind: "not_found" } as const;
      if (isFinalRepeating(record.status)) return { kind: "ended", status: record.status } as const;
      if (record.pending !== null) return { kind: "already_waiting" } as const;
      if (record.current !== null && !termsChanged(record.current, terms)) {
        return { kind: "no_change" } as const;
      }
      const payee = await checkPayee(tx, terms);
      if (typeof payee === "string") return { kind: payee } as const;
      const payeeConfirmed = confirmPayee(payee, confirm, member.userId, now);
      if (typeof payeeConfirmed === "string") return { kind: payeeConfirmed } as const;
      const approved = !needsSetupApproval(terms, await ownersLine(tx));
      const version = record.lastVersion + 1;
      const termsId = await tx.addTerms({
        repeatingId: id,
        version,
        terms,
        proposedBy: member.userId,
        approved: false,
        payeeConfirmed,
      });
      if (approved) await approve(tx, record, termsId);
      return { kind: "changed", item: await reread(tx, id, today), approved } as const;
    });
  };
}

export type SetDateAmountOutcome =
  | { readonly kind: "forbidden" }
  | { readonly kind: "not_found" }
  | { readonly kind: "not_variable" }
  | { readonly kind: "not_a_due_date" }
  | { readonly kind: "bad_amount" }
  /** `overCeiling`: that date will wait for approval (rule 5). */
  | { readonly kind: "set"; readonly item: RepeatingView; readonly overCeiling: boolean };

export function setDateAmount(deps: RepeatingDeps) {
  return async (
    member: Member,
    id: string,
    input: { dueOn: string; amountMinor: bigint },
  ): Promise<SetDateAmountOutcome> => {
    if (!controls(member)) return { kind: "forbidden" };
    const today = lagosDay(deps.clock.now());
    return deps.store.inWorkspace(member.workspaceId, async (tx) => {
      const record = await tx.find(id, true);
      if (record === null) return { kind: "not_found" } as const;
      const terms = record.current;
      if (terms === null || terms.amountKind !== "up_to" || isFinalRepeating(record.status)) {
        return { kind: "not_variable" } as const;
      }
      const day = input.dueOn;
      if (!isLocalDay(day) || day < today) return { kind: "not_a_due_date" } as const;
      if (dueOn(terms, firstIndexOnOrAfter(terms, day)) !== day) {
        return { kind: "not_a_due_date" } as const;
      }
      if (input.amountMinor <= 0n || input.amountMinor > 1_000_000_000_000_000n) {
        return { kind: "bad_amount" } as const;
      }
      await tx.setDateAmount({
        repeatingId: id,
        dueOn: day,
        amountMinor: input.amountMinor,
        setBy: member.userId,
      });
      return {
        kind: "set",
        item: await reread(tx, id, today),
        overCeiling: amountForDate(terms, input.amountMinor).overCeiling,
      } as const;
    });
  };
}

export type StatusOutcome =
  | { readonly kind: "forbidden" }
  | { readonly kind: "not_found" }
  | { readonly kind: "cannot_move"; readonly status: RepeatingStatus }
  /** Rule 10: confirm the new bank details first. */
  | { readonly kind: "confirm_bank_details" }
  /** Rule 10: the payee was replaced; change the terms to the new one first. */
  | { readonly kind: "payee_disabled" }
  | { readonly kind: "moved"; readonly item: RepeatingView };

function move(
  deps: RepeatingDeps,
  to: (record: RepeatingRecord) => RepeatingStatus,
  extra?: (tx: RepeatingTransaction, record: RepeatingRecord) => Promise<StatusOutcome | null>,
) {
  return async (member: Member, id: string): Promise<StatusOutcome> => {
    if (!controls(member)) return { kind: "forbidden" };
    const today = lagosDay(deps.clock.now());
    return deps.store.inWorkspace(member.workspaceId, async (tx) => {
      const record = await tx.find(id, true);
      if (record === null) return { kind: "not_found" } as const;
      const target = to(record);
      if (!canMoveRepeating(record.status, target)) {
        return { kind: "cannot_move", status: record.status } as const;
      }
      const stop = extra === undefined ? null : await extra(tx, record);
      if (stop !== null) return stop;
      await tx.setStatus(id, target, target === "paused" ? "person" : null, target === "active");
      // A stop also ends a version that waits, so nobody approves a dead one.
      if (target === "stopped" && record.pending !== null) {
        await tx.setTermsState(record.pending.id, "declined");
      }
      return { kind: "moved", item: await reread(tx, id, today) } as const;
    });
  };
}

export const pauseRepeating = (deps: RepeatingDeps) => move(deps, () => "paused");

export const stopRepeating = (deps: RepeatingDeps) => move(deps, () => "stopped");

/**
 * Resume a paused payment. Dates that passed while it was paused are
 * skipped (rule 11). After failures the count starts again (rule 9). After a
 * bank change (rule 10) a person confirms the new details, and the payee it
 * pays must still be live: a replaced payee means changing the terms first.
 */
export function resumeRepeating(deps: RepeatingDeps) {
  return (member: Member, id: string, confirmBankDetails: boolean) =>
    move(
      deps,
      () => "active",
      async (tx, record) => {
        if (!resumeNeedsConfirmation(record.pauseReason)) return null;
        if (!confirmBankDetails) return { kind: "confirm_bank_details" };
        if (record.current === null) return null;
        const payee = await tx.payee(record.current.payeeId);
        return payee === null || payee.status === "disabled" ? { kind: "payee_disabled" } : null;
      },
    )(member, id);
}

export type PassDateOutcome =
  | { readonly kind: "passed"; readonly item: RepeatingView }
  | { readonly kind: "forbidden" }
  | { readonly kind: "not_found" }
  /** No limit stops its open date, or the date is already being paid. */
  | { readonly kind: "nothing_to_pass" };

/**
 * Unit 61, rules 4 and 8: an owner's yes past the limits that stop one
 * date. The yes covers that date and those limits only; the runner pays it
 * at once. The database checks the owner again.
 */
export function passRepeatingDate(deps: RepeatingDeps) {
  return async (member: Member, id: string): Promise<PassDateOutcome> => {
    if (!isOwner(member)) return { kind: "forbidden" };
    const today = lagosDay(deps.clock.now());
    return deps.store.inWorkspace(member.workspaceId, async (tx) => {
      const record = await tx.find(id, true);
      if (record === null) return { kind: "not_found" } as const;
      if (record.status !== "active") return { kind: "nothing_to_pass" } as const;
      const check = await tx.limitCheck(record.id);
      if (check === null) return { kind: "nothing_to_pass" } as const;
      // Already approved past every limit that stops it: nothing new to say yes to.
      if (check.limits.every((l) => check.passed.includes(l))) {
        return { kind: "nothing_to_pass" } as const;
      }
      const out = await tx.passDate(member.userId, check.runId);
      if (out.kind === "not_owner") return { kind: "forbidden" } as const;
      if (out.kind === "not_open") return { kind: "nothing_to_pass" } as const;
      const fresh = (await tx.find(record.id)) ?? record;
      return { kind: "passed", item: await view(tx, fresh, today) } as const;
    });
  };
}
