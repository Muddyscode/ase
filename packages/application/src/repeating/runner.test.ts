/* eslint-disable @typescript-eslint/require-await -- the fakes answer at once, but must keep the ports' async shape. */
import {
  AgentId,
  WorkspaceId,
  instant,
  lagosTime,
  PAY_HOUR,
  type Answerer,
  type Instant,
  type LocalDay,
  type PassableLimit,
  type PauseReason,
  type RepeatingStatus,
  type RepeatingTerms,
} from "@ase/domain";
import { beforeEach, describe, expect, it } from "vitest";
import type { SubmitCommand, SubmitResult } from "../intents/submit-spend-intent";
import type { StoredIntent } from "../ports";
import type {
  OpenRun,
  OpenRunState,
  FinalRunState,
  RepeatingRecord,
  RunnerStore,
  RunnerTransaction,
  StoredTerms,
} from "./ports";
import {
  DAILY_LIMIT,
  OWNER_GONE,
  dayWords,
  limitWords,
  nairaWords,
  runRepeating,
  type CheckSeen,
} from "./runner";

const WS = WorkspaceId("00000000-0000-4000-8000-000000000001");
const DESK = AgentId("20000000-0000-4000-8000-000000000001");
const BANK = "10000000-0000-4000-8000-000000000001";
const RID = "30000000-0000-4000-8000-000000000001";

const rent = (over: Partial<RepeatingTerms> = {}): RepeatingTerms => ({
  rail: "transfer",
  payeeId: BANK,
  amountKind: "fixed",
  amountMinor: 15_000_000n,
  ceilingMinor: null,
  every: "month",
  startsOn: "2026-12-20",
  ends: "never",
  endsOn: null,
  endCount: null,
  ...over,
});

interface Run {
  id: string;
  termsId: string;
  dueOn: LocalDay;
  state: OpenRunState | FinalRunState;
  amountMinor: bigint | null;
  attempts: number;
  firstAttemptAt: Instant | null;
  nextAttemptAt: Instant | null;
  failureCode: string | null;
  remindedAt: Instant | null;
  heldSince: Instant | null;
  heldNoticeAt: Instant | null;
  limitsStopping: PassableLimit[];
  pass: OpenRun["pass"];
}

interface Intent {
  id: string;
  key: string;
  status: string;
  failureCode: string | null;
  checks: CheckSeen[];
}

/** One repeating payment, its dates and the payments they made. */
function world(terms: RepeatingTerms = rent()) {
  let now = lagosTime("2026-12-19", PAY_HOUR);
  const state = {
    status: "active" as RepeatingStatus,
    pauseReason: null as PauseReason | null,
    paidCount: 0,
    failuresInRow: 0,
    nextRunAt: now as Instant | null,
    leased: false,
  };
  const approved: StoredTerms = {
    ...terms,
    id: "t1",
    version: 1,
    state: "approved",
    proposedBy: "u-owner",
    createdAt: now,
    decidedAt: now,
    answers: [],
    payeeConfirmed: null,
  };
  let current = approved;
  const allTerms = new Map<string, StoredTerms>([["t1", approved]]);
  const runs: Run[] = [];
  const attempts: { runId: string; no: number; intentId: string | null }[] = [];
  const intents: Intent[] = [];
  const notices: { title: string; body: string }[] = [];
  const people: Record<string, Answerer> = {
    "u-owner": { userId: "u-owner", role: "owner", limitMinor: null },
  };
  const amounts = new Map<LocalDay, bigint>();
  const submitted: SubmitCommand[] = [];
  let submitAnswer: ((c: SubmitCommand) => SubmitResult) | null = null;
  let hasDesk = true;
  let previewAnswer: CheckSeen[] = [];
  const previewed: { command: SubmitCommand; at: Instant }[] = [];

  const record = (): RepeatingRecord => ({
    id: RID,
    label: "Rent",
    status: state.status,
    pauseReason: state.pauseReason,
    paidCount: state.paidCount,
    failuresInRow: state.failuresInRow,
    createdBy: "u-owner",
    createdAt: now,
    endedAt: null,
    current: state.status === "awaiting_approval" ? null : current,
    lastVersion: current.version,
    pending: null,
    payee: {
      id: BANK,
      label: "Landlord",
      kind: "bank_account",
      status: "active",
      verifiedName: "LAND LORD",
      replacesAnother: false,
    },
  });

  const open = (): OpenRun | null => {
    const r = runs.find((x) => ["upcoming", "held", "paying", "retry_wait"].includes(x.state));
    if (r === undefined) return null;
    const t = allTerms.get(r.termsId)!;
    const last = attempts.filter((a) => a.runId === r.id).at(-1);
    const intent = last?.intentId == null ? null : intents.find((i) => i.id === last.intentId)!;
    return {
      id: r.id,
      dueOn: r.dueOn,
      state: r.state as OpenRunState,
      amountMinor: r.amountMinor,
      attempts: r.attempts,
      firstAttemptAt: r.firstAttemptAt,
      nextAttemptAt: r.nextAttemptAt,
      terms: { ...t, payeeConfirmedBy: t.payeeConfirmed?.by ?? null },
      lastIntent:
        intent === null
          ? null
          : {
              id: intent.id,
              status: intent.status,
              failureCode: intent.failureCode,
              checks: intent.checks,
            },
      remindedAt: r.remindedAt,
      heldSince: r.heldSince,
      heldNoticeAt: r.heldNoticeAt,
      limitsStopping: [...r.limitsStopping],
      pass: r.pass,
    };
  };

  const tx: RunnerTransaction = {
    async find(id) {
      return id === RID ? record() : null;
    },
    async answerer(userId) {
      return people[userId] ?? null;
    },
    async setStatus(_id, status, reason) {
      state.status = status;
      state.pauseReason = reason;
      state.nextRunAt = now; // the wake trigger
    },
    async desk() {
      return hasDesk ? DESK : null;
    },
    async openRun() {
      return open();
    },
    async lastDue() {
      return runs.at(-1)?.dueOn ?? null;
    },
    async dateAmount(_id, due) {
      return amounts.get(due) ?? null;
    },
    async intentByKey(_desk, key) {
      return intents.find((i) => i.key === key)?.id ?? null;
    },
    async addRun({ termsId, dueOn, amountMinor }) {
      if (runs.some((r) => r.dueOn === dueOn)) throw new Error("one row per date");
      const id = `run-${runs.length + 1}`;
      runs.push({
        id,
        termsId,
        dueOn,
        state: "upcoming",
        amountMinor,
        attempts: 0,
        firstAttemptAt: null,
        nextAttemptAt: null,
        failureCode: null,
        remindedAt: null,
        heldSince: null,
        heldNoticeAt: null,
        limitsStopping: [],
        pass: null,
      });
      return id;
    },
    async updateRun(runId, u) {
      const r = runs.find((x) => x.id === runId)!;
      if (["paid", "failed", "declined", "skipped"].includes(r.state)) {
        throw new Error("a final date does not change");
      }
      r.state = u.state;
      if (u.amountMinor !== undefined) r.amountMinor = u.amountMinor;
      if (u.attempts !== undefined) r.attempts = u.attempts;
      if (u.firstAttemptAt !== undefined) r.firstAttemptAt = u.firstAttemptAt;
      if (u.nextAttemptAt !== undefined) r.nextAttemptAt = u.nextAttemptAt;
      if (u.failureCode !== undefined) r.failureCode = u.failureCode;
      if (u.remindedAt !== undefined) r.remindedAt = u.remindedAt;
      if (u.heldSince !== undefined) r.heldSince = u.heldSince;
      if (u.heldNoticeAt !== undefined) r.heldNoticeAt = u.heldNoticeAt;
      if (u.limitsStopping !== undefined) r.limitsStopping = [...(u.limitsStopping ?? [])];
    },
    async addAttempt(runId, no) {
      attempts.push({ runId, no, intentId: null });
    },
    async linkAttempt(runId, no, intentId) {
      const a = attempts.find((x) => x.runId === runId && x.no === no)!;
      if (a.intentId !== null) throw new Error("linked once");
      a.intentId = intentId;
    },
    async setCounters(_id, paid, failures) {
      state.paidCount = paid;
      state.failuresInRow = failures;
    },
    async notify(_id, title, body) {
      notices.push({ title, body });
    },
    async release(_id, next) {
      state.nextRunAt = next;
      state.leased = false;
    },
  };

  const store: RunnerStore = {
    async claim(_limit, _lease, at) {
      if (state.nextRunAt === null || state.nextRunAt > at || state.leased) return [];
      state.leased = true;
      return [{ id: RID, workspaceId: WS, seenNextRunAt: state.nextRunAt }];
    },
    inWorkspace: (_ws, fn) => fn(tx),
  };

  const submit = async (c: SubmitCommand): Promise<SubmitResult> => {
    submitted.push(c);
    if (submitAnswer !== null) return submitAnswer(c);
    const found = intents.find((i) => i.key === c.idempotencyKey);
    const intent = found ?? {
      id: `intent-${intents.length + 1}`,
      key: c.idempotencyKey,
      status: "evaluating",
      failureCode: null,
      checks: [],
    };
    if (found === undefined) intents.push(intent);
    return {
      kind: found === undefined ? "created" : "replayed",
      intent: { id: intent.id } as unknown as StoredIntent,
    };
  };

  const errors: unknown[] = [];
  const run = runRepeating({
    store,
    clock: { now: () => now },
    submit,
    hasher: { sha256Hex: (t) => `h:${t.length}`, equal: (a, b) => a === b },
    preview: async (command, at) => {
      previewed.push({ command, at });
      return previewAnswer;
    },
    onError: (_id, e) => errors.push(e),
  });

  return {
    state,
    runs,
    attempts,
    intents,
    notices,
    submitted,
    people,
    amounts,
    errors,
    run,
    at: (t: Instant) => {
      now = t;
    },
    /** Moves the clock and ticks once, as the minute cron does. */
    tickAt: async (t: Instant) => {
      now = t;
      return run();
    },
    intent: (status: string, failureCode: string | null = null, checks: CheckSeen[] = []) => {
      const i = intents.at(-1)!;
      i.status = status;
      i.failureCode = failureCode;
      i.checks = checks;
      state.nextRunAt = now; // the payment moving wakes the runner (0043)
    },
    previewWith: (checks: CheckSeen[]) => {
      previewAnswer = checks;
    },
    previewed,
    /** The owner said yes to the bank's name when they set it up. */
    confirmPayee: () => {
      const payeeConfirmed = { name: "LAND LORD", by: "u-owner", signedInAt: now };
      current = { ...current, payeeConfirmed };
      allTerms.set(current.id, current);
    },
    /** An owner says yes past the limits stopping the open date (0048's function). */
    pass: (by = "u-owner") => {
      const r = runs.find((x) => ["upcoming", "held"].includes(x.state))!;
      const upToMinor = amounts.get(r.dueOn) ?? allTerms.get(r.termsId)!.amountMinor;
      r.pass = { rules: [...r.limitsStopping], by, upToMinor };
      state.nextRunAt = now;
    },
    setTerms: (t: RepeatingTerms, id: string) => {
      current = { ...approved, ...t, id, version: current.version + 1 };
      allTerms.set(id, current);
      state.nextRunAt = now;
    },
    answerWith: (f: ((c: SubmitCommand) => SubmitResult) | null) => {
      submitAnswer = f;
    },
    noDesk: () => {
      hasDesk = false;
    },
  };
}

const day = (d: LocalDay, hour = PAY_HOUR) => lagosTime(d, hour);
const HOUR = 3_600_000;

let w: ReturnType<typeof world>;
beforeEach(() => {
  w = world();
});

describe("words", () => {
  it("writes naira and days the way people read them", () => {
    expect(nairaWords(15_000_000n)).toBe("₦150,000.00");
    expect(nairaWords(5n)).toBe("₦0.05");
    expect(nairaWords(123_456_789_01n)).toBe("₦123,456,789.01");
    expect(dayWords("2026-12-20")).toBe("20 December 2026");
  });
});

describe("the reminder and the payment", () => {
  it("reminds the day before at 09:00 and pays on the day (rule 6)", async () => {
    const report = await w.tickAt(day("2026-12-19"));
    expect(report.reminded).toBe(1);
    expect(w.runs).toMatchObject([{ dueOn: "2026-12-20", state: "upcoming" }]);
    expect(w.notices[0]).toEqual({
      title: "Rent pays tomorrow",
      body: "₦150,000.00 goes out on 20 December 2026. Pause it before then to skip this date.",
    });
    expect(w.state.nextRunAt).toBe(day("2026-12-20"));
    expect(w.submitted).toHaveLength(0);

    await w.tickAt(day("2026-12-20"));
    expect(w.runs[0]).toMatchObject({ state: "paying", attempts: 1 });
    expect(w.submitted).toHaveLength(1);
    const c = w.submitted[0]!;
    expect(c).toMatchObject({
      agent: { agentId: DESK, workspaceId: WS },
      idempotencyKey: `repeating:${RID}:2026-12-20:1`,
      rail: "transfer",
      amountMinor: 15_000_000n,
      currency: "NGN",
      payeeId: BANK,
      merchant: null,
      preparedBy: "u-owner",
      authorised: { payTo: { payeeId: BANK }, upToMinor: 15_000_000n },
    });
  });

  it("sends a receipt and plans the next date once paid", async () => {
    await w.tickAt(day("2026-12-19"));
    await w.tickAt(day("2026-12-20"));
    w.intent("settled");
    const report = await w.run();
    expect(report.paid).toBe(1);
    expect(w.runs[0]!.state).toBe("paid");
    expect(w.state).toMatchObject({ paidCount: 1, failuresInRow: 0 });
    expect(w.notices.at(-1)).toEqual({
      title: "Rent is paid",
      body: "₦150,000.00 went out for 20 December 2026.",
    });
    // The next date is 20 January; it is planned and checked three days before.
    expect(w.state.nextRunAt).toBe(day("2027-01-17"));
  });

  it("waits while the payment is on its way or with a person", async () => {
    await w.tickAt(day("2026-12-20"));
    w.intent("awaiting_approval");
    await w.run();
    expect(w.runs[0]!.state).toBe("paying");
    expect(w.state.nextRunAt).toBe(instant(day("2026-12-20") + HOUR));
  });

  it("pays without a reminder when it first looks on the day", async () => {
    await w.tickAt(day("2026-12-20", 11));
    expect(w.runs).toMatchObject([{ dueOn: "2026-12-20", state: "paying" }]);
    expect(w.notices).toHaveLength(0);
  });

  it("pays nothing above the ceiling until an owner allows that one payment (unit 68, rule 3)", async () => {
    w = world(
      rent({
        rail: "bill",
        amountKind: "up_to",
        amountMinor: 1_500_000n,
        ceilingMinor: 2_000_000n,
      }),
    );
    w.amounts.set("2026-12-20", 2_500_000n);
    await w.tickAt(day("2026-12-19"));
    expect(w.notices[0]!.body).toBe(
      "₦25,000.00 goes out on 20 December 2026, above the amount you approved, so it is not paid until an owner allows that one payment.",
    );
    w.previewWith([OVER_APPROVED]);
    await w.tickAt(day("2026-12-20"));
    expect(w.submitted).toHaveLength(0);
    expect(w.runs[0]).toMatchObject({ state: "held", limitsStopping: ["approval_threshold"] });
    expect(w.notices.at(-1)).toEqual({
      title: "Rent is waiting for an owner",
      body:
        "the amount you approved stops the 20 December 2026 payment, so nothing is paid and it waits. " +
        "An owner can approve this one date past it on the repeating payments screen, or raise the limit on the rules screen. " +
        "With no answer in 72 hours, it is declined.",
    });

    // Raised after the owner's yes: they never agreed to that amount.
    w.pass();
    w.amounts.set("2026-12-20", 2_600_000n);
    w.at(instant(day("2026-12-20") + 4 * HOUR));
    await w.run();
    expect(w.submitted).toHaveLength(0);
    expect(w.previewed.at(-1)!.command.authorised?.ownerPass).toBeUndefined();

    w.pass();
    await w.run();
    expect(w.submitted).toMatchObject([
      {
        amountMinor: 2_600_000n,
        authorised: {
          upToMinor: 2_000_000n,
          ownerPass: { rules: ["approval_threshold"], by: "u-owner" },
        },
      },
    ]);
  });

  it("names who confirmed the payee at set-up, so a new one doesn't wait (unit 68, rule 2)", async () => {
    await w.tickAt(day("2026-12-20"));
    expect(w.submitted[0]!.authorised?.payeeConfirmedBy).toBeUndefined();
    w = world();
    w.confirmPayee();
    await w.tickAt(day("2026-12-20"));
    expect(w.submitted[0]!.authorised?.payeeConfirmedBy).toBe("u-owner");
  });

  it("takes an amount set after the reminder", async () => {
    w = world(rent({ amountKind: "up_to", amountMinor: 1_500_000n, ceilingMinor: 2_000_000n }));
    await w.tickAt(day("2026-12-19"));
    w.amounts.set("2026-12-20", 1_800_000n);
    await w.tickAt(day("2026-12-20"));
    expect(w.submitted[0]!.amountMinor).toBe(1_800_000n);
  });

  it("ends when the schedule is over", async () => {
    w = world(rent({ ends: "after_count", endCount: 1 }));
    await w.tickAt(day("2026-12-20"));
    w.intent("settled");
    await w.run();
    expect(w.state.status).toBe("ended");
    expect(w.notices.at(-1)!.title).toBe("Rent has ended");
  });
});

describe("failures (rules 7, 8 and 9)", () => {
  it("retries a bank error twice within 24 hours, then gives up on the date", async () => {
    await w.tickAt(day("2026-12-20"));
    const first = day("2026-12-20");
    w.intent("failed", "payout_failed");
    await w.run();
    expect(w.runs[0]).toMatchObject({ state: "retry_wait", nextAttemptAt: first + HOUR });
    expect(w.state.nextRunAt).toBe(first + HOUR);

    await w.tickAt(instant(first + HOUR));
    expect(w.submitted.at(-1)!.idempotencyKey).toBe(`repeating:${RID}:2026-12-20:2`);
    w.intent("failed", "payout_failed");
    await w.run();
    expect(w.runs[0]).toMatchObject({ state: "retry_wait", nextAttemptAt: first + 6 * HOUR });

    await w.tickAt(instant(first + 6 * HOUR));
    w.intent("failed", "payout_failed");
    const report = await w.run();
    expect(report.failed).toBe(1);
    expect(w.runs[0]).toMatchObject({ state: "failed", attempts: 3, failureCode: "payout_failed" });
    expect(w.state.failuresInRow).toBe(1);
    expect(w.notices.at(-1)).toEqual({
      title: "Rent was not paid",
      body:
        "The 20 December 2026 payment did not go through (a bank or network error, after trying again). " +
        "It will not be added to the next date.",
    });
    // Rule 8: the next date is the next one in the schedule, at its own amount.
    expect(w.state.nextRunAt).toBe(day("2027-01-17"));
  });

  it("never retries a refusal", async () => {
    await w.tickAt(day("2026-12-20"));
    w.intent("failed", "payout_refused");
    await w.run();
    expect(w.runs[0]).toMatchObject({
      state: "failed",
      attempts: 1,
      failureCode: "payout_refused",
    });
    expect(w.submitted).toHaveLength(1);
  });

  it("treats a payment its rules blocked as refused", async () => {
    await w.tickAt(day("2026-12-20"));
    w.intent("blocked");
    await w.run();
    expect(w.runs[0]).toMatchObject({ state: "failed", failureCode: "blocked" });
  });

  it("does not count a declined date as a failure", async () => {
    await w.tickAt(day("2026-12-20"));
    w.intent("rejected");
    await w.run();
    expect(w.runs[0]!.state).toBe("declined");
    expect(w.state.failuresInRow).toBe(0);
    expect(w.notices.at(-1)!.title).toBe("Rent was not paid");
  });

  it("pauses after the third failed date in a row and says so", async () => {
    w.state.failuresInRow = 2;
    await w.tickAt(day("2026-12-20"));
    w.intent("failed", "payout_refused");
    await w.run();
    expect(w.state).toMatchObject({ status: "paused", pauseReason: "failures", failuresInRow: 3 });
    expect(w.notices.at(-1)!.title).toBe("Rent is paused");
  });

  it("starts the count again after a payment goes through", async () => {
    w.state.failuresInRow = 2;
    await w.tickAt(day("2026-12-20"));
    w.intent("settled");
    await w.run();
    expect(w.state.failuresInRow).toBe(0);
  });

  it("fails the date if the owner who set it up is no longer an owner", async () => {
    delete w.people["u-owner"];
    await w.tickAt(day("2026-12-20"));
    expect(w.submitted).toHaveLength(0);
    expect(w.runs[0]).toMatchObject({ state: "failed", failureCode: OWNER_GONE, attempts: 0 });
    expect(w.notices.at(-1)!.body).toContain("the owner who set it up is no longer an owner");
  });

  it("fails the date if the workspace has no payments desk", async () => {
    w.noDesk();
    await w.tickAt(day("2026-12-20"));
    expect(w.runs[0]).toMatchObject({ state: "failed", failureCode: "no_desk" });
  });

  it("retries later when a sandbox made its payments for the day", async () => {
    w.answerWith(() => ({ kind: "daily_limit", limit: 50 }));
    await w.tickAt(day("2026-12-20"));
    expect(w.runs[0]).toMatchObject({ state: "retry_wait", attempts: 1 });
    w.answerWith(null);
    await w.tickAt(instant(day("2026-12-20") + HOUR));
    expect(w.runs[0]).toMatchObject({ state: "paying", attempts: 2 });
    expect(DAILY_LIMIT).toBe("daily_limit");
  });
});

describe("missed dates, pauses and changes (rules 3, 8 and 11)", () => {
  it("skips a date whose day passed and never adds it to the next", async () => {
    await w.tickAt(day("2026-12-19"));
    // Down for two days: the 20 December date is skipped.
    await w.tickAt(day("2026-12-22"));
    expect(w.runs[0]!.state).toBe("skipped");
    expect(w.submitted).toHaveLength(0);
    expect(w.state.nextRunAt).toBe(day("2027-01-17"));
  });

  it("skips an upcoming date once paused", async () => {
    await w.tickAt(day("2026-12-19"));
    w.state.status = "paused";
    w.state.pauseReason = "person";
    w.state.nextRunAt = day("2026-12-19", 10);
    await w.tickAt(day("2026-12-19", 10));
    expect(w.runs[0]!.state).toBe("skipped");
    expect(w.state.nextRunAt).toBeNull();
  });

  it("still sends the receipt for a payment that went out before a stop", async () => {
    await w.tickAt(day("2026-12-20"));
    w.state.status = "stopped";
    w.intent("settled");
    await w.run();
    expect(w.runs[0]!.state).toBe("paid");
    expect(w.state.paidCount).toBe(1);
    expect(w.notices.at(-1)!.title).toBe("Rent is paid");
    expect(w.state.nextRunAt).toBeNull();
  });

  it("does not retry a failed date once paused", async () => {
    await w.tickAt(day("2026-12-20"));
    w.state.status = "paused";
    w.state.pauseReason = "person";
    w.intent("failed", "payout_failed");
    await w.run();
    expect(w.runs[0]!.state).toBe("failed");
    expect(w.state.failuresInRow).toBe(0);
  });

  it("drops an upcoming date that newer approved terms no longer have", async () => {
    await w.tickAt(day("2026-12-19"));
    w.setTerms(rent({ startsOn: "2026-12-27", every: "week" }), "t2");
    await w.tickAt(day("2026-12-19", 11));
    expect(w.runs[0]!.state).toBe("skipped");
    expect(w.state.nextRunAt).toBe(day("2026-12-24"));
  });

  it("keeps an upcoming date that newer terms still have, under its own terms", async () => {
    await w.tickAt(day("2026-12-19"));
    w.setTerms(rent({ amountMinor: 16_000_000n }), "t2");
    await w.tickAt(day("2026-12-20"));
    expect(w.runs[0]!.state).toBe("paying");
    expect(w.submitted[0]!.amountMinor).toBe(15_000_000n);
  });
});

describe("crashes and replays", () => {
  it("finds the same payment again when the answer was never written down", async () => {
    await w.tickAt(day("2026-12-20"));
    // As if the tick died after the payment was made but before linking it.
    w.attempts[0]!.intentId = null;
    w.intent("settled");
    await w.run();
    expect(w.submitted).toHaveLength(1);
    expect(w.attempts[0]!.intentId).toBe(w.intents[0]!.id);
    expect(w.runs[0]!.state).toBe("paid");
  });

  it("logs an error and backs off instead of failing the tick", async () => {
    w.answerWith(() => ({ kind: "key_reused" }));
    const report = await w.tickAt(day("2026-12-20"));
    expect(report.errors).toBe(1);
    expect(w.errors).toHaveLength(1);
    expect(w.state.nextRunAt).toBe(instant(day("2026-12-20") + 15 * 60_000));
  });

  it("does nothing before anything is due", async () => {
    w.state.nextRunAt = day("2026-12-19");
    const report = await w.tickAt(day("2026-12-18"));
    expect(report.looked).toBe(0);
  });
});

const CAP: CheckSeen = { rule: "single_payment_cap", outcome: "block", code: "over_single_cap" };
const BUDGET: CheckSeen = { rule: "period_budget", outcome: "block", code: "over_period_budget" };
const OVER_APPROVED: CheckSeen = {
  rule: "approval_threshold",
  outcome: "review",
  code: "over_approved_amount",
};
const COOLING: CheckSeen = { rule: "payee_allowed", outcome: "block", code: "payee_cooling_off" };

describe("limits an owner can pass (unit 61)", () => {
  it("names the limits plainly", () => {
    expect(limitWords(["single_payment_cap"])).toBe("the one-payment limit");
    expect(limitWords(["single_payment_cap", "period_budget", "time_window"])).toBe(
      "the one-payment limit, the budget and the allowed hours",
    );
  });

  it("checks three days before, as if paying at 09:00 on the day, and warns of a limit", async () => {
    w = world();
    w.at(day("2026-12-17"));
    w.state.nextRunAt = day("2026-12-17");
    w.previewWith([CAP]);
    await w.run();
    expect(w.previewed[0]!.at).toBe(day("2026-12-20"));
    expect(w.runs[0]).toMatchObject({ state: "upcoming", limitsStopping: ["single_payment_cap"] });
    expect(w.notices[0]).toEqual({
      title: "Rent may be stopped by a limit",
      body:
        "As things stand, the one-payment limit would stop the 20 December 2026 payment. " +
        "An owner can approve this one date past it on the repeating payments screen, or raise the limit on the rules screen.",
    });
    // The reminder says so again, the day before.
    await w.tickAt(day("2026-12-19"));
    expect(w.notices.at(-1)!.body).toContain("but the one-payment limit would stop it.");
  });

  it("warns of what no owner can pass, without offering a yes", async () => {
    w.previewWith([COOLING]);
    await w.tickAt(day("2026-12-19"));
    expect(w.notices[0]).toEqual({
      title: "Rent may not go out",
      body: "As things stand, the 20 December 2026 payment would be stopped because its payee is still in its waiting period.",
    });
    expect(w.runs[0]!.limitsStopping).toEqual([]);
  });

  it("looks first on its day, so a held date leaves no blocked payment", async () => {
    w = world();
    w.previewWith([CAP]);
    await w.tickAt(day("2026-12-20"));
    expect(w.submitted).toHaveLength(0);
    expect(w.runs[0]).toMatchObject({
      state: "held",
      attempts: 0,
      heldSince: day("2026-12-20"),
      limitsStopping: ["single_payment_cap"],
    });
    expect(w.notices.at(-1)!.title).toBe("Rent is waiting for an owner");
    w.at(instant(day("2026-12-20") + HOUR));
    w.pass();
    await w.run();
    expect(w.submitted).toHaveLength(1);
    expect(w.submitted[0]).toMatchObject({
      idempotencyKey: `repeating:${RID}:2026-12-20:1`,
      authorised: { ownerPass: { rules: ["single_payment_cap"], by: "u-owner" } },
    });
  });

  it("holds a date a limit stops on its day, and doesn't count it as a failure", async () => {
    await w.tickAt(day("2026-12-20"));
    w.intent("blocked", null, [CAP]);
    await w.run();
    expect(w.runs[0]).toMatchObject({
      state: "held",
      heldSince: day("2026-12-20"),
      limitsStopping: ["single_payment_cap"],
    });
    expect(w.state.failuresInRow).toBe(0);
    expect(w.notices.at(-1)!.title).toBe("Rent is waiting for an owner");
    expect(w.state.nextRunAt).toBe(instant(day("2026-12-20") + 4 * HOUR));
  });

  it("pays at once when an owner says yes, past exactly those limits", async () => {
    await w.tickAt(day("2026-12-20"));
    w.intent("blocked", null, [CAP]);
    await w.run();
    w.at(instant(day("2026-12-20") + HOUR));
    w.pass();
    await w.run();
    expect(w.runs[0]).toMatchObject({ state: "paying", attempts: 2 });
    expect(w.submitted.at(-1)).toMatchObject({
      idempotencyKey: `repeating:${RID}:2026-12-20:2`,
      authorised: { ownerPass: { rules: ["single_payment_cap"], by: "u-owner" } },
    });
  });

  it("pays when the limit was raised, at the next look", async () => {
    await w.tickAt(day("2026-12-20"));
    w.intent("blocked", null, [CAP]);
    await w.run();
    w.previewWith([]);
    await w.tickAt(instant(day("2026-12-20") + 4 * HOUR));
    expect(w.runs[0]).toMatchObject({ state: "paying", attempts: 2 });
    expect(w.submitted.at(-1)!.authorised?.ownerPass).toBeUndefined();
  });

  it("reminds every 4 hours while still stopped, then declines at 72 hours", async () => {
    await w.tickAt(day("2026-12-20"));
    w.intent("blocked", null, [CAP]);
    await w.run();
    w.previewWith([CAP, BUDGET]);
    await w.tickAt(instant(day("2026-12-20") + 4 * HOUR));
    expect(w.runs[0]).toMatchObject({
      state: "held",
      heldNoticeAt: instant(day("2026-12-20") + 4 * HOUR),
      limitsStopping: ["single_payment_cap", "period_budget"],
    });
    expect(w.notices.at(-1)!.body).toContain("the one-payment limit and the budget still stops");
    w.state.nextRunAt = instant(day("2026-12-20") + 72 * HOUR);
    await w.tickAt(instant(day("2026-12-20") + 72 * HOUR));
    expect(w.runs[0]!.state).toBe("declined");
    expect(w.state.failuresInRow).toBe(0);
    expect(w.notices.at(-1)!.body).toContain("waited 72 hours for an owner's yes and was declined");
  });

  it("fails a held date that something no owner can pass now stops", async () => {
    await w.tickAt(day("2026-12-20"));
    w.intent("blocked", null, [CAP]);
    await w.run();
    w.previewWith([CAP, COOLING]);
    await w.tickAt(instant(day("2026-12-20") + 4 * HOUR));
    expect(w.runs[0]).toMatchObject({ state: "failed", failureCode: "blocked" });
  });

  it("skips a held date once paused", async () => {
    await w.tickAt(day("2026-12-20"));
    w.intent("blocked", null, [CAP]);
    await w.run();
    w.state.status = "paused";
    w.state.nextRunAt = day("2026-12-20", 10);
    await w.tickAt(day("2026-12-20", 10));
    expect(w.runs[0]!.state).toBe("skipped");
  });

  it("fails as before when something no owner can pass stops it on the day", async () => {
    await w.tickAt(day("2026-12-20"));
    w.intent("blocked", null, [CAP, COOLING]);
    await w.run();
    expect(w.runs[0]).toMatchObject({ state: "failed", failureCode: "blocked" });
  });
});
