import {
  InvalidRepeatingError,
  WorkspaceId,
  instant,
  type Answerer,
  type PauseReason,
  type RepeatingStatus,
  type RepeatingTerms,
} from "@ase/domain";
import { beforeEach, describe, expect, it } from "vitest";
import type { Member, MemberRole } from "../member/ports";
import type {
  DateAmount,
  LimitCheck,
  PayeeConfirmation,
  RepeatingPayee,
  RepeatingRecord,
  RepeatingStore,
  StoredTerms,
  TermsState,
} from "./ports";
import {
  answerRepeating,
  passRepeatingDate,
  changeRepeating,
  getRepeating,
  listRepeating,
  pauseRepeating,
  resumeRepeating,
  setDateAmount,
  setUpRepeating,
  stopRepeating,
  type ConfirmInput,
} from "./repeating";

const WS = WorkspaceId("00000000-0000-4000-8000-000000000001");
// 18 December 2026, 10:00 in Lagos.
const NOW = instant(Date.UTC(2026, 11, 18, 9));
const clock = { now: () => NOW };
const fresh = { signedInAt: NOW, issuedAt: NOW };

const BANK = "10000000-0000-4000-8000-000000000001";
const BILLER = "10000000-0000-4000-8000-000000000002";
const OLD_BANK = "10000000-0000-4000-8000-000000000003";

const NEW_BANK = "10000000-0000-4000-8000-000000000004";

const bank = (id: string, label: string): RepeatingPayee => ({
  id,
  label,
  kind: "bank_account",
  status: "active",
  verifiedName: "LAND LORD",
  replacesAnother: false,
});

const member = (userId: string, role: MemberRole): Member => ({ userId, workspaceId: WS, role });
const owner = member("u-owner", "owner");
const owner2 = member("u-owner2", "owner");
const approver = member("u-approver", "approver");
const payer = member("u-payer", "payer");
const developer = member("u-dev", "developer");

const rent = (over: Partial<RepeatingTerms> = {}): RepeatingTerms => ({
  rail: "transfer",
  payeeId: BANK,
  amountKind: "fixed",
  amountMinor: 15_000_000n, // ₦150,000
  ceilingMinor: null,
  every: "month",
  startsOn: "2027-01-31",
  ends: "never",
  endsOn: null,
  endCount: null,
  ...over,
});

const power = (over: Partial<RepeatingTerms> = {}): RepeatingTerms =>
  rent({
    rail: "bill",
    payeeId: BILLER,
    amountKind: "up_to",
    amountMinor: 1_500_000n,
    ceilingMinor: 2_000_000n,
    startsOn: "2026-12-20",
    ...over,
  });

interface Row {
  id: string;
  label: string;
  status: RepeatingStatus;
  pauseReason: PauseReason | null;
  paidCount: number;
  failuresInRow: number;
  createdBy: string;
}

/** An in-memory store with the same rules the 0042 triggers enforce. */
function world() {
  const rows: Row[] = [];
  const terms: ({ -readonly [K in keyof StoredTerms]: StoredTerms[K] } & {
    repeatingId: string;
  })[] = [];
  const amounts: (DateAmount & { repeatingId: string })[] = [];
  const checks = new Map<string, LimitCheck>();
  const payees = new Map<string, RepeatingPayee>([
    [BANK, bank(BANK, "Landlord")],
    [BILLER, { ...bank(BILLER, "Electricity"), kind: "biller", verifiedName: null }],
    [OLD_BANK, { ...bank(OLD_BANK, "Old account"), status: "disabled" }],
    [NEW_BANK, { ...bank(NEW_BANK, "Landlord"), replacesAnother: true }],
  ]);
  const people: Record<string, Answerer> = {
    "u-owner": { userId: "u-owner", role: "owner", limitMinor: null },
    "u-owner2": { userId: "u-owner2", role: "owner", limitMinor: null },
    "u-approver": { userId: "u-approver", role: "approver", limitMinor: 500_000_000n },
  };
  let n = 0;
  const record = (r: Row): RepeatingRecord => {
    const mine = terms.filter((t) => t.repeatingId === r.id);
    return {
      ...r,
      createdAt: NOW,
      endedAt: null,
      current: mine.find((t) => t.state === "approved") ?? null,
      pending: mine.find((t) => t.state === "awaiting_approval") ?? null,
      lastVersion: Math.max(0, ...mine.map((t) => t.version)),
      payee: payees.get(mine.at(-1)?.payeeId ?? "") ?? null,
    };
  };
  const addTerms = (
    repeatingId: string,
    version: number,
    t: RepeatingTerms,
    by: string,
    ok: boolean,
    payeeConfirmed: PayeeConfirmation | null,
  ) => {
    n += 1;
    const id = `t-${n}`;
    terms.push({
      ...t,
      id,
      repeatingId,
      version,
      state: ok ? "approved" : "awaiting_approval",
      proposedBy: by,
      createdAt: NOW,
      decidedAt: ok ? NOW : null,
      answers: [],
      payeeConfirmed,
    });
    return id;
  };
  const store: RepeatingStore = {
    inWorkspace: (_ws, fn) =>
      fn({
        deskThreshold: () => Promise.resolve(60_000_000n), // ₦600,000
        singleApproverMax: () => Promise.resolve(500_000_000n), // ₦5m
        answerer: (id) => Promise.resolve(people[id] ?? null),
        payee: (id) => Promise.resolve(payees.get(id) ?? null),
        list: () => Promise.resolve(rows.map(record).reverse()),
        find: (id) => {
          const r = rows.find((x) => x.id === id);
          return Promise.resolve(r === undefined ? null : record(r));
        },
        create: ({ label, createdBy, terms: t, approved, payeeConfirmed }) => {
          n += 1;
          const id = `r-${n}`;
          rows.push({
            id,
            label,
            status: approved ? "active" : "awaiting_approval",
            pauseReason: null,
            paidCount: 0,
            failuresInRow: 0,
            createdBy,
          });
          addTerms(id, 1, t, createdBy, approved, payeeConfirmed);
          return Promise.resolve(id);
        },
        addTerms: (i) =>
          Promise.resolve(
            addTerms(i.repeatingId, i.version, i.terms, i.proposedBy, i.approved, i.payeeConfirmed),
          ),
        setTermsState: (id: string, state: TermsState) => {
          const t = terms.find((x) => x.id === id);
          if (t === undefined) throw new Error("no terms");
          if (
            state === "approved" &&
            terms.some((x) => x.repeatingId === t.repeatingId && x.state === "approved")
          ) {
            throw new Error("two approved versions");
          }
          t.state = state;
          return Promise.resolve();
        },
        addAnswer: ({ termsId, userId, step, answer }) => {
          const t = terms.find((x) => x.id === termsId)!;
          t.answers = [...t.answers, { userId, step, answer }];
          return Promise.resolve();
        },
        setStatus: (id, status, pauseReason, resetFailures) => {
          const r = rows.find((x) => x.id === id)!;
          r.status = status;
          r.pauseReason = pauseReason;
          if (resetFailures === true) r.failuresInRow = 0;
          return Promise.resolve();
        },
        setDateAmount: ({ repeatingId, dueOn, amountMinor, setBy }) => {
          amounts.push({ repeatingId, dueOn, amountMinor, setBy, setAt: NOW });
          return Promise.resolve();
        },
        dateAmounts: (id, from) =>
          Promise.resolve(amounts.filter((a) => a.repeatingId === id && a.dueOn >= from).reverse()),
        limitCheck: (id) => Promise.resolve(checks.get(id) ?? null),
        passDate: (userId, runId) => {
          const entry = [...checks.entries()].find(([, c]) => c.runId === runId);
          if (entry === undefined) return Promise.resolve({ kind: "not_open" as const });
          if (people[userId]?.role !== "owner")
            return Promise.resolve({ kind: "not_owner" as const });
          const [id, c] = entry;
          checks.set(id, { ...c, passed: c.limits, passedBy: userId });
          return Promise.resolve({ kind: "passed" as const, limits: c.limits });
        },
      }),
  };
  return { store, rows, terms, payees, checks };
}

let w: ReturnType<typeof world>;
let deps: { store: RepeatingStore; clock: typeof clock };
beforeEach(() => {
  w = world();
  deps = { store: w.store, clock };
});

async function created(terms: RepeatingTerms, label = "Rent") {
  const out = await setUpRepeating(deps)(owner, { label, terms });
  if (out.kind !== "created") throw new Error(out.kind);
  return out;
}

describe("setting up", () => {
  it("is for owners only (rule 12)", async () => {
    for (const m of [approver, payer, developer]) {
      expect((await setUpRepeating(deps)(m, { label: "Rent", terms: rent() })).kind).toBe(
        "forbidden",
      );
    }
  });

  it("is active at once when the owner's own line covers it", async () => {
    const out = await created(rent());
    expect(out.approved).toBe(true);
    expect(out.item.record.status).toBe("active");
    expect(out.item.nextDueOn).toBe("2027-01-31");
  });

  it("waits for approval above the owner's line (₦600,000)", async () => {
    const out = await created(rent({ amountMinor: 60_000_001n }));
    expect(out.approved).toBe(false);
    expect(out.item.record.status).toBe("awaiting_approval");
    expect(out.item.nextDueOn).toBeNull();
  });

  it("judges a bill that varies by its ceiling", async () => {
    const out = await created(power({ amountMinor: 100n, ceilingMinor: 60_000_001n }));
    expect(out.approved).toBe(false);
  });

  it("refuses a disabled payee, the wrong kind of payee, or a bad name", async () => {
    const set = (terms: RepeatingTerms, label = "Rent") =>
      setUpRepeating(deps)(owner, { label, terms });
    expect((await set(rent({ payeeId: OLD_BANK }))).kind).toBe("payee_disabled");
    expect((await set(rent({ payeeId: BILLER }))).kind).toBe("payee_wrong_kind");
    expect((await set(rent({ payeeId: "10000000-0000-4000-8000-00000000000f" }))).kind).toBe(
      "payee_not_found",
    );
    expect((await set(rent(), "   ")).kind).toBe("bad_label");
  });

  it("throws for terms the rules don't allow", async () => {
    await expect(
      setUpRepeating(deps)(owner, { label: "x", terms: rent({ startsOn: "2026-12-17" }) }),
    ).rejects.toThrow(InvalidRepeatingError);
  });
});

describe("confirming the bank's name, to skip a new payee's wait (unit 68, rule 2)", () => {
  const MINUTE = 60_000;
  const at = (signedInAt: number | null) => ({
    signedInAt: signedInAt === null ? null : instant(signedInAt),
    issuedAt: NOW,
  });
  const set = (confirm: ConfirmInput, terms = rent()) =>
    setUpRepeating(deps)(owner, { label: "Rent", terms, confirm });

  it("keeps the owner's yes, the name and the sign-in with the terms", async () => {
    const signedInAt = NOW - 14 * MINUTE;
    const out = await set({ name: "LAND LORD", session: at(signedInAt) });
    expect(out.kind === "created" && out.item.record.current?.payeeConfirmed).toEqual({
      name: "LAND LORD",
      by: "u-owner",
      signedInAt,
    });
    expect((await created(rent())).item.record.current?.payeeConfirmed).toBeNull();
  });

  it("needs a sign-in in the last 15 minutes", async () => {
    for (const s of [NOW - 16 * MINUTE, NOW + MINUTE, null]) {
      expect((await set({ name: "LAND LORD", session: at(s) })).kind).toBe("confirm_fresh_sign_in");
    }
  });

  it("needs the name the bank gave", async () => {
    expect((await set({ name: "SOMEONE ELSE", session: fresh })).kind).toBe("payee_name_differs");
  });

  it("never covers changed bank details, or a biller, which has no bank name", async () => {
    const yes = { name: "LAND LORD", session: fresh };
    expect((await set(yes, rent({ payeeId: NEW_BANK }))).kind).toBe("payee_must_wait");
    expect((await set(yes, power())).kind).toBe("payee_must_wait");
    expect(w.rows).toHaveLength(0);
  });

  it("belongs to the terms it was given for: new terms ask again", async () => {
    const out = await set({ name: "LAND LORD", session: fresh });
    if (out.kind !== "created") throw new Error(out.kind);
    const id = out.item.record.id;
    const more = rent({ amountMinor: 16_000_000n });
    const changed = await changeRepeating(deps)(owner, id, more);
    expect(changed.kind === "changed" && changed.item.record.current?.payeeConfirmed).toBeNull();
    const again = await changeRepeating(deps)(owner, id, rent(), {
      name: "LAND LORD",
      session: fresh,
    });
    expect(again.kind === "changed" && again.item.record.current?.payeeConfirmed?.by).toBe(
      "u-owner",
    );
  });
});

describe("approving", () => {
  it("needs someone other than the person who set it up (rule 7)", async () => {
    const { item } = await created(rent({ amountMinor: 90_000_000n }));
    const out = await answerRepeating(deps)(owner, item.record.id, "approve", fresh);
    expect(out).toEqual({ kind: "refused", why: "prepared_it" });
  });

  it("an approver within their limit approves; it becomes active", async () => {
    const { item } = await created(rent({ amountMinor: 90_000_000n }));
    const out = await answerRepeating(deps)(approver, item.record.id, "approve", fresh);
    expect(out.kind).toBe("approved");
    if (out.kind === "approved") expect(out.item.record.status).toBe("active");
  });

  it("above ₦5m an owner answers first and a second person confirms", async () => {
    const { item } = await created(rent({ amountMinor: 600_000_000n }));
    const id = item.record.id;
    expect(await answerRepeating(deps)(approver, id, "approve", fresh)).toEqual({
      kind: "refused",
      why: "owner_first",
    });
    expect((await answerRepeating(deps)(owner2, id, "approve", fresh)).kind).toBe(
      "awaiting_second",
    );
    // The approver's ₦5m limit is below ₦6m.
    expect(await answerRepeating(deps)(approver, id, "approve", fresh)).toEqual({
      kind: "refused",
      why: "above_limit",
    });
  });

  it("a declined setup ends", async () => {
    const { item } = await created(rent({ amountMinor: 90_000_000n }));
    const out = await answerRepeating(deps)(approver, item.record.id, "decline", fresh);
    expect(out.kind).toBe("declined");
    if (out.kind === "declined") expect(out.item.record.status).toBe("declined");
  });

  it("payers and developers can't answer", async () => {
    const { item } = await created(rent({ amountMinor: 90_000_000n }));
    expect((await answerRepeating(deps)(payer, item.record.id, "approve", fresh)).kind).toBe(
      "forbidden",
    );
  });

  it("there is nothing to answer once it runs", async () => {
    const { item } = await created(rent());
    expect((await answerRepeating(deps)(approver, item.record.id, "approve", fresh)).kind).toBe(
      "nothing_waiting",
    );
  });
});

describe("changing (rule 3)", () => {
  it("takes over at once under the owner's line, replacing the old terms", async () => {
    const { item } = await created(rent());
    const out = await changeRepeating(deps)(
      owner,
      item.record.id,
      rent({ amountMinor: 16_000_000n }),
    );
    expect(out.kind).toBe("changed");
    if (out.kind === "changed") {
      expect(out.approved).toBe(true);
      expect(out.item.record.current?.amountMinor).toBe(16_000_000n);
      expect(out.item.record.current?.version).toBe(2);
    }
  });

  it("above the line, waits while the approved terms keep running", async () => {
    const { item } = await created(rent());
    const id = item.record.id;
    const out = await changeRepeating(deps)(owner, id, rent({ amountMinor: 70_000_000n }));
    expect(out.kind === "changed" && !out.approved).toBe(true);
    if (out.kind === "changed") {
      expect(out.item.record.current?.amountMinor).toBe(15_000_000n);
      expect(out.item.record.pending?.amountMinor).toBe(70_000_000n);
      expect(out.item.nextDueOn).toBe("2027-01-31");
    }
    expect((await changeRepeating(deps)(owner, id, rent({ amountMinor: 1n }))).kind).toBe(
      "already_waiting",
    );
    // A declined change leaves the old terms running, and the next version is 3.
    await answerRepeating(deps)(approver, id, "decline", fresh);
    const after = await getRepeating(deps)(owner, id);
    expect(after.kind === "found" && after.item.record.status).toBe("active");
    const again = await changeRepeating(deps)(owner, id, rent({ amountMinor: 17_000_000n }));
    expect(again.kind === "changed" && again.item.record.current?.version).toBe(3);
  });

  it("refuses the same terms, and a stopped payment", async () => {
    const { item } = await created(rent());
    expect((await changeRepeating(deps)(owner, item.record.id, rent())).kind).toBe("no_change");
    await stopRepeating(deps)(owner, item.record.id);
    expect(
      (await changeRepeating(deps)(owner, item.record.id, rent({ amountMinor: 1n }))).kind,
    ).toBe("ended");
  });

  it("is for owners only", async () => {
    const { item } = await created(rent());
    expect(
      (await changeRepeating(deps)(approver, item.record.id, rent({ amountMinor: 1n }))).kind,
    ).toBe("forbidden");
  });
});

describe("a bill's amount for one date (rule 5)", () => {
  it("is used for that date, and above the ceiling that date waits", async () => {
    const { item } = await created(power());
    const id = item.record.id;
    expect(item.nextDueOn).toBe("2026-12-20");
    expect(item.nextAmountMinor).toBe(1_500_000n);
    const within = await setDateAmount(deps)(approver, id, {
      dueOn: "2026-12-20",
      amountMinor: 1_800_000n,
    });
    expect(within.kind === "set" && within.overCeiling).toBe(false);
    if (within.kind === "set") expect(within.item.nextAmountMinor).toBe(1_800_000n);
    const above = await setDateAmount(deps)(owner, id, {
      dueOn: "2026-12-20",
      amountMinor: 2_500_000n,
    });
    expect(above.kind === "set" && above.overCeiling).toBe(true);
    if (above.kind === "set") expect(above.item.nextOverCeiling).toBe(true);
  });

  it("only on a real coming date of a bill that varies", async () => {
    const bill = await created(power());
    const set = (id: string, dueOn: string) =>
      setDateAmount(deps)(owner, id, { dueOn, amountMinor: 1n });
    expect((await set(bill.item.record.id, "2026-12-21")).kind).toBe("not_a_due_date");
    expect((await set(bill.item.record.id, "2026-11-20")).kind).toBe("not_a_due_date");
    const fixed = await created(rent());
    expect((await set(fixed.item.record.id, "2027-01-31")).kind).toBe("not_variable");
    expect(
      (
        await setDateAmount(deps)(payer, bill.item.record.id, {
          dueOn: "2027-01-20",
          amountMinor: 1n,
        })
      ).kind,
    ).toBe("forbidden");
  });
});

describe("pause, resume and stop (rule 11)", () => {
  it("the owner or an approver pauses and resumes; payers can't", async () => {
    const { item } = await created(rent());
    const id = item.record.id;
    expect((await pauseRepeating(deps)(payer, id)).kind).toBe("forbidden");
    const paused = await pauseRepeating(deps)(approver, id);
    expect(paused.kind === "moved" && paused.item.record.pauseReason).toBe("person");
    expect((await resumeRepeating(deps)(owner, id, false)).kind).toBe("moved");
  });

  it("a waiting setup can't be paused, only stopped, which ends its waiting terms", async () => {
    const { item } = await created(rent({ amountMinor: 90_000_000n }));
    const id = item.record.id;
    expect((await pauseRepeating(deps)(owner, id)).kind).toBe("cannot_move");
    expect((await stopRepeating(deps)(owner, id)).kind).toBe("moved");
    expect(w.terms.find((t) => t.repeatingId === id)?.state).toBe("declined");
    expect((await resumeRepeating(deps)(owner, id, false)).kind).toBe("cannot_move");
  });

  it("after a bank change, resuming needs the new details confirmed (rule 10)", async () => {
    const { item } = await created(rent());
    const id = item.record.id;
    w.rows.find((r) => r.id === id)!.status = "paused";
    w.rows.find((r) => r.id === id)!.pauseReason = "bank_change";
    expect((await resumeRepeating(deps)(owner, id, false)).kind).toBe("confirm_bank_details");
    w.payees.set(BANK, { ...w.payees.get(BANK)!, status: "disabled" });
    expect((await resumeRepeating(deps)(owner, id, true)).kind).toBe("payee_disabled");
    w.payees.set(BANK, { ...w.payees.get(BANK)!, status: "active" });
    expect((await resumeRepeating(deps)(owner, id, true)).kind).toBe("moved");
  });

  it("resuming after failures starts the count again (rule 9)", async () => {
    const { item } = await created(rent());
    const row = w.rows.find((r) => r.id === item.record.id)!;
    Object.assign(row, { status: "paused", pauseReason: "failures", failuresInRow: 3 });
    await resumeRepeating(deps)(owner, item.record.id, false);
    expect(row.failuresInRow).toBe(0);
  });
});

describe("reading", () => {
  it("is for everyone who sees the money, not developers", async () => {
    await created(rent());
    expect((await listRepeating(deps)(developer)).kind).toBe("forbidden");
    const list = await listRepeating(deps)(payer);
    expect(list.kind === "listed" && list.items.length).toBe(1);
  });
});

describe("an owner's yes past a limit (unit 61)", () => {
  it("is for owners only, covers the limits stopping the open date, and shows on the item", async () => {
    const out = await created(rent());
    const id = out.item.record.id;
    w.checks.set(id, {
      runId: "run-1",
      dueOn: "2026-12-20",
      state: "held",
      limits: ["single_payment_cap"],
      passed: [],
      passedBy: null,
      heldSince: NOW,
    });
    for (const m of [approver, payer, developer]) {
      expect(await passRepeatingDate(deps)(m, id)).toEqual({ kind: "forbidden" });
    }
    const passed = await passRepeatingDate(deps)(owner, id);
    expect(passed.kind).toBe("passed");
    expect(passed.kind === "passed" && passed.item.limitCheck).toMatchObject({
      passed: ["single_payment_cap"],
      passedBy: "u-owner",
    });
    // A second yes for the same limits has nothing new to cover.
    expect(await passRepeatingDate(deps)(owner, id)).toEqual({ kind: "nothing_to_pass" });
  });

  it("has nothing to pass when no limit stops the next date", async () => {
    const out = await created(rent());
    expect(await passRepeatingDate(deps)(owner, out.item.record.id)).toEqual({
      kind: "nothing_to_pass",
    });
  });
});
