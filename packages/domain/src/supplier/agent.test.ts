import { describe, expect, it } from "vitest";
import { PAY_HOUR, lagosTime } from "../repeating/runs";
import { instant, type Instant } from "../time/instant";
import {
  askAbove,
  billKey,
  billStep,
  morningFrom,
  regularNext,
  regularStart,
  regularStep,
  tellNow,
  type BillToPay,
  type EndedTry,
  type Regular,
} from "./agent";
import type { AskReason, PlannedBill } from "./supplier";

const DUE = "2027-01-08"; // a Friday
const HOUR = 3_600_000;
const on = (day: string, hour = PAY_HOUR): Instant => lagosTime(day, hour);
const later = (at: Instant, ms: number): Instant => instant(at + ms);

const bill = (over: Partial<BillToPay> = {}): BillToPay => ({
  amountMinor: 8_500_000n,
  dueOn: DUE,
  tries: [],
  waitingFor: null,
  waitingSince: null,
  told: 0,
  lookAt: null,
  ...over,
});
const step = (
  now: Instant,
  b: Partial<BillToPay> = {},
  askBecause: AskReason[] = [],
  left = 15_000_000n,
  askAboveMinor = 60_000_000n,
) => {
  const plan: PlannedBill = { id: "b", payOn: DUE, askBecause, leftInWeekMinor: left };
  return billStep({ bill: bill(b), plan, askAboveMinor, now });
};
const tried = (status: string, madeAt: Instant, code: string | null = null): EndedTry => ({
  status,
  failureCode: code,
  allowed: false,
  madeAt,
  endedAt: later(madeAt, 60_000),
});

describe("when a bill goes to the engine", () => {
  it("at 09:00 on its due date, or at once when late, up to what is left of the week", () => {
    expect(step(later(on(DUE), -1))).toEqual({ kind: "wait", at: on(DUE) });
    expect(step(on(DUE))).toEqual({ kind: "pay", upToMinor: 15_000_000n, asks: false });
    expect(step(on("2027-01-20", 3))).toMatchObject({ kind: "pay", asks: false });
  });

  it("at 09:00 the day before when a person has to say yes (rule 16)", () => {
    expect(step(on("2027-01-07", 8), {}, ["over_week"], 100n)).toEqual({
      kind: "wait",
      at: on("2027-01-07"),
    });
    expect(step(on("2027-01-07"), {}, ["over_week"], 100n)).toEqual({
      kind: "pay",
      upToMinor: 100n,
      asks: true,
    });
    expect(step(on("2027-01-07"), {}, ["may_be_repeat"])).toMatchObject({
      upToMinor: 0n,
      asks: true,
    });
    expect(step(on("2027-01-07"), {}, ["above_ask_line"], 15_000_000n, 5_000_000n)).toMatchObject({
      upToMinor: 5_000_000n,
      asks: true,
    });
  });

  it("never asks above less than the two-person line", () => {
    expect(askAbove(60_000_000n, 500_000_000n)).toBe(60_000_000n);
    expect(askAbove(900_000_000n, 500_000_000n)).toBe(500_000_000n);
  });

  it("waits until it said it would look again", () => {
    const lookAt = later(on(DUE), HOUR);
    expect(step(on(DUE), { lookAt })).toEqual({ kind: "wait", at: lookAt });
    expect(step(lookAt, { lookAt })).toMatchObject({ kind: "pay" });
  });

  it("has a key for each try, so a retry finds the same payment", () => {
    expect(billKey("b", 2)).toBe("supplier-bill:b:2");
  });
});

describe("a supplier no owner said yes to", () => {
  const because: AskReason[] = ["supplier_needs_yes"];
  it("tells the owner the day before, on the next two mornings, then stops", () => {
    const first = on("2027-01-07", 11);
    expect(step(on("2027-01-07", 8), {}, because)).toMatchObject({ kind: "wait" });
    expect(step(first, {}, because)).toEqual({ kind: "tell", code: "supplier_needs_yes" });
    const told = (n: number) =>
      ({ waitingFor: "supplier_needs_yes", waitingSince: first, told: n }) as const;
    expect(step(first, told(1), because)).toEqual({ kind: "wait", at: on("2027-01-08") });
    expect(step(on("2027-01-08"), told(1), because)).toMatchObject({ kind: "tell" });
    expect(step(on("2027-01-08"), told(2), because)).toEqual({
      kind: "wait",
      at: on("2027-01-09"),
    });
    expect(step(on("2027-01-20"), told(3), because)).toEqual({ kind: "wait", at: null });
    // Another reason is news.
    expect(tellNow(bill(told(3)), "new_bank_details", first)).toBe(true);
  });
});

describe("after a payment that sent no money", () => {
  const over: AskReason[] = ["over_week"];
  const asked = on("2027-01-07");

  it("nobody answered: asks on the next mornings, three times in all (rule 17)", () => {
    const one = [tried("expired", asked)];
    expect(step(on("2027-01-07", 12), { tries: one }, over, 0n)).toEqual({
      kind: "wait",
      at: on("2027-01-08"),
    });
    expect(step(on("2027-01-08"), { tries: one }, over, 0n)).toMatchObject({ kind: "pay" });
    const three = ["2027-01-07", "2027-01-08", "2027-01-09"].map((d) => tried("expired", on(d)));
    const now = on("2027-01-10");
    expect(step(now, { tries: three }, over, 0n)).toEqual({ kind: "tell", code: "no_answer" });
    expect(step(now, { tries: three, waitingFor: "no_answer" }, over, 0n)).toEqual({
      kind: "wait",
      at: null,
    });
    // The owner raised the allowance: it no longer needs an answer.
    expect(step(now, { tries: three })).toMatchObject({ kind: "pay", asks: false });
  });

  it("a check that keeps asking about an allowed bill is heard three times too", () => {
    const held = ["2027-01-08", "2027-01-09", "2027-01-10"].map((d) => ({
      ...tried("expired", on(d)),
      allowed: true,
    }));
    expect(step(on("2027-01-08", 12), { tries: held.slice(0, 1) })).toEqual({
      kind: "wait",
      at: on("2027-01-09"),
    });
    expect(step(on("2027-01-11"), { tries: held })).toEqual({ kind: "tell", code: "no_answer" });
  });

  it("a bank error is tried twice more, a refusal or a returned payment never", () => {
    const failed = (code: string, n = 1) =>
      Array.from({ length: n }, (_, i) => tried("failed", later(on(DUE), i * HOUR), code));
    const wait = step(later(on(DUE), 2 * 60_000), { tries: failed("network", 1) });
    expect(wait).toMatchObject({ kind: "wait" });
    expect(step(on("2027-01-12"), { tries: failed("network", 2) })).toMatchObject({ kind: "pay" });
    expect(step(on("2027-01-12"), { tries: failed("network", 3) })).toEqual({
      kind: "tell",
      code: "bank_error",
    });
    expect(step(on("2027-01-12"), { tries: failed("payout_reversed") })).toEqual({
      kind: "tell",
      code: "returned",
    });
  });

  it("a blocked one is looked at again after four hours, three times in all", () => {
    const one = [tried("blocked", on(DUE))];
    expect(step(on(DUE, 10), { tries: one })).toEqual({ kind: "wait", at: on(DUE, 13) });
    expect(step(on(DUE, 13), { tries: one })).toMatchObject({ kind: "pay" });
    expect(step(on(DUE, 22), { tries: [...one, ...one, ...one] })).toEqual({
      kind: "tell",
      code: "blocked",
    });
  });

  it("morningFrom is the next 09:00, or now when it is 09:00", () => {
    expect(morningFrom(on(DUE))).toBe(on(DUE));
    expect(morningFrom(later(on(DUE), 1))).toBe(on("2027-01-09"));
  });
});

describe("regular bills (rule 13)", () => {
  const regular = (over: Partial<Regular> = {}): Regular => ({
    every: "week",
    firstDue: DUE,
    amountMinor: 2_000_000n,
    doneThrough: null,
    figureDue: null,
    remindedOn: null,
    ...over,
  });

  it("comes every week, or on the same day of the month and its last day when shorter", () => {
    expect(regularNext(regular())).toBe(DUE);
    expect(regularNext(regular({ doneThrough: DUE }))).toBe("2027-01-15");
    const monthly = { every: "month", firstDue: "2027-01-31" } as const;
    expect(regularNext(regular({ ...monthly, doneThrough: "2027-01-31" }))).toBe("2027-02-28");
    expect(regularNext(regular({ ...monthly, doneThrough: "2027-02-28" }))).toBe("2027-03-31");
    expect(() => regularStart("2027-01-03", "2027-01-04")).toThrow(/past/);
  });

  it("a fixed one makes its bill three days before", () => {
    expect(regularStep(regular(), on("2027-01-05", 8))).toEqual({
      kind: "wait",
      at: on("2027-01-05"),
    });
    expect(regularStep(regular(), on("2027-01-05"))).toEqual({
      kind: "make",
      due: DUE,
      amountMinor: 2_000_000n,
    });
  });

  it("a changing one asks three days before, the day before and on the day, then moves on", () => {
    const at = (now: Instant, remindedOn: string | null) =>
      regularStep(regular({ amountMinor: null, figureDue: remindedOn && DUE, remindedOn }), now);
    expect(at(on("2027-01-05"), null)).toEqual({ kind: "remind", due: DUE });
    expect(at(on("2027-01-05"), "2027-01-05")).toEqual({ kind: "wait", at: on("2027-01-07") });
    expect(at(on("2027-01-07"), "2027-01-05")).toEqual({ kind: "remind", due: DUE });
    expect(at(on("2027-01-07"), "2027-01-07")).toEqual({ kind: "wait", at: on(DUE) });
    expect(at(on(DUE), "2027-01-07")).toEqual({ kind: "remind", due: DUE });
    expect(at(on(DUE), DUE)).toEqual({ kind: "wait", at: lagosTime("2027-01-09", 0) });
    expect(at(on("2027-01-09"), DUE)).toEqual({
      kind: "missed",
      due: DUE,
      through: DUE,
      many: false,
    });
  });

  it("never catches up on dates that passed", () => {
    expect(regularStep(regular(), on(DUE))).toMatchObject({ kind: "make", due: DUE });
    expect(regularStep(regular(), on("2027-01-09"))).toMatchObject({ kind: "missed", many: false });
    expect(regularStep(regular(), on("2027-06-01"))).toEqual({
      kind: "missed",
      due: DUE,
      through: "2027-05-31",
      many: true,
    });
  });
});
