import { describe, expect, it } from "vitest";
import {
  InvalidSupplierError,
  billFacts,
  branchName,
  invoiceKey,
  mayBeRepeat,
  mondayOf,
  planBills,
  sameFacts,
  supplierStanding,
  weeklyAllowance,
  type BillFacts,
  type OpenBill,
} from "./supplier";

const N = (naira: number) => BigInt(naira) * 100n;
const TODAY = "2027-01-04"; // a Monday
const facts = (over: Partial<BillFacts> = {}): BillFacts => ({
  supplierId: "s1",
  branchId: "yaba",
  amountMinor: N(85_000),
  dueOn: "2027-01-08",
  invoiceNumber: "1042",
  ...over,
});
const fieldOf = (fn: () => unknown): string | null => {
  try {
    fn();
    return null;
  } catch (e) {
    if (e instanceof InvalidSupplierError) return e.field;
    throw e;
  }
};

describe("a supplier's standing", () => {
  it("is the owner's yes to the account it has now", () => {
    const s = { stopped: false, payeeId: "p1", payeeRemoved: false, approvedPayeeId: "p1" };
    expect(supplierStanding(s)).toBe("approved");
    expect(supplierStanding({ ...s, approvedPayeeId: null })).toBe("needs_yes");
    expect(supplierStanding({ ...s, payeeId: "p2" })).toBe("new_bank_details");
    expect(supplierStanding({ ...s, payeeRemoved: true })).toBe("payee_removed");
    expect(supplierStanding({ ...s, payeeId: "p2", stopped: true })).toBe("stopped");
  });

  it("allows zero a week, which means always ask, and never less", () => {
    expect(weeklyAllowance(0n)).toBe(0n);
    expect(fieldOf(() => weeklyAllowance(-1n))).toBe("weeklyAllowance");
    expect(fieldOf(() => weeklyAllowance(1_000_000_000_000_001n))).toBe("weeklyAllowance");
  });
});

describe("a bill's facts", () => {
  it("trims the invoice number and keeps the rest", () => {
    expect(billFacts(facts({ invoiceNumber: " INV-7 " }), TODAY).invoiceNumber).toBe("INV-7");
    expect(billFacts(facts({ invoiceNumber: null, branchId: null }), TODAY)).toMatchObject({
      invoiceNumber: null,
      branchId: null,
    });
  });

  it("names the field that is wrong", () => {
    const bad = (over: Partial<BillFacts>) => fieldOf(() => billFacts(facts(over), TODAY));
    expect(bad({ amountMinor: 0n })).toBe("amount");
    expect(bad({ dueOn: "2027-02-30" })).toBe("dueOn");
    expect(bad({ dueOn: "2028-01-05" })).toBeNull();
    expect(bad({ dueOn: "2028-01-06" })).toBe("dueOn");
    expect(bad({ dueOn: "2026-10-06" })).toBeNull();
    expect(bad({ dueOn: "2026-10-05" })).toBe("dueOn");
    expect(bad({ invoiceNumber: " - " })).toBe("invoiceNumber");
    expect(bad({ invoiceNumber: "9".repeat(61) })).toBe("invoiceNumber");
  });

  it("reads one invoice number written two ways as the same", () => {
    expect(invoiceKey("INV-1042")).toBe(invoiceKey("inv 1042"));
    expect(invoiceKey("1042")).not.toBe(invoiceKey("1043"));
    // Where digits are split matters: these are two invoices.
    expect(invoiceKey("1/11")).not.toBe(invoiceKey("11/1"));
    expect(invoiceKey("2026-01 / 7")).toBe(invoiceKey("2026/01-7"));
  });

  it("compares every fact", () => {
    expect(sameFacts(facts(), facts())).toBe(true);
    for (const over of [
      { supplierId: "s2" },
      { branchId: null },
      { amountMinor: 1n },
      { dueOn: "2027-01-09" },
      { invoiceNumber: null },
    ]) {
      expect(sameFacts(facts(), facts(over))).toBe(false);
    }
  });

  it("limits a branch's name", () => {
    expect(branchName("  Yaba ")).toBe("Yaba");
    expect(fieldOf(() => branchName("  "))).toBe("name");
    expect(fieldOf(() => branchName("x".repeat(61)))).toBe("name");
  });
});

describe("a bill that may be a repeat", () => {
  it("is the same supplier, branch and amount, due under 7 days apart", () => {
    expect(mayBeRepeat(facts(), facts({ dueOn: "2027-01-14", invoiceNumber: "9" }))).toBe(true);
    expect(mayBeRepeat(facts(), facts({ dueOn: "2027-01-02" }))).toBe(true);
  });

  it("is not next week's bill, another branch's or another amount", () => {
    expect(mayBeRepeat(facts(), facts({ dueOn: "2027-01-15" }))).toBe(false);
    expect(mayBeRepeat(facts(), facts({ branchId: "lekki" }))).toBe(false);
    expect(mayBeRepeat(facts(), facts({ amountMinor: N(85_001) }))).toBe(false);
  });
});

describe("the week", () => {
  it("starts on Monday", () => {
    expect(mondayOf("2027-01-04")).toBe("2027-01-04");
    expect(mondayOf("2027-01-10")).toBe("2027-01-04");
    expect(mondayOf("2027-01-11")).toBe("2027-01-11");
    expect(mondayOf("2027-01-01")).toBe("2026-12-28");
    expect(mondayOf("2000-01-01")).toBe("1999-12-27");
  });
});

describe("which bills pay by themselves", () => {
  const bill = (id: string, naira: number, dueOn: string, repeat = false): OpenBill => ({
    id,
    amountMinor: N(naira),
    dueOn,
    mayBeRepeat: repeat,
  });
  const plan = (
    bills: readonly OpenBill[],
    over: Partial<Parameters<typeof planBills>[0]> = {},
  ): Record<string, readonly string[]> =>
    Object.fromEntries(
      planBills({
        today: TODAY,
        standing: "approved",
        allowanceMinor: N(150_000),
        askAboveMinor: null,
        paidByWeek: new Map(),
        bills,
        ...over,
      }).map((p) => [p.id, p.askBecause]),
    );

  it("asks about the bill that passes the week, and pays the one before it", () => {
    // Recorded in the other order: the due date decides.
    expect(plan([bill("lekki", 90_000, "2027-01-09"), bill("yaba", 85_000, "2027-01-08")])).toEqual(
      { yaba: [], lekki: ["over_week"] },
    );
  });

  it("lets a bill use the week exactly, and not one kobo more", () => {
    expect(plan([bill("a", 150_000, "2027-01-08")])).toEqual({ a: [] });
    const over = { ...bill("a", 0, "2027-01-08"), amountMinor: N(150_000) + 1n };
    expect(plan([over])).toEqual({ a: ["over_week"] });
  });

  it("is not beaten by splitting a big bill", () => {
    const pieces = ["a", "b", "c", "d"].map((id) => bill(id, 50_000, "2027-01-08"));
    expect(plan(pieces)).toEqual({ a: [], b: [], c: [], d: ["over_week"] });
  });

  it("counts bills that wait, so a later small one still asks", () => {
    expect(plan([bill("big", 200_000, "2027-01-07"), bill("small", 1_000, "2027-01-08")])).toEqual({
      big: ["over_week"],
      small: ["over_week"],
    });
  });

  it("starts again on Monday, and counts what was already paid", () => {
    const bills = [bill("sun", 100_000, "2027-01-10"), bill("mon", 100_000, "2027-01-11")];
    expect(plan(bills)).toEqual({ sun: [], mon: [] });
    expect(plan(bills, { paidByWeek: new Map([["2027-01-04", N(60_000)]]) })).toEqual({
      sun: ["over_week"],
      mon: [],
    });
  });

  it("counts a late bill in the week it would be paid", () => {
    const late = planBills({
      today: TODAY,
      standing: "approved",
      allowanceMinor: N(150_000),
      askAboveMinor: null,
      paidByWeek: new Map(),
      bills: [bill("late", 100_000, "2026-12-20"), bill("now", 100_000, "2027-01-08")],
    });
    expect(late).toEqual([
      { id: "late", payOn: TODAY, askBecause: [], leftInWeekMinor: N(150_000) },
      { id: "now", payOn: "2027-01-08", askBecause: ["over_week"], leftInWeekMinor: N(50_000) },
    ]);
  });

  it("asks above the owner's line even when the week has room", () => {
    const bills = [bill("a", 60_000, "2027-01-08"), bill("b", 50_000, "2027-01-08")];
    expect(plan(bills, { askAboveMinor: N(50_000) })).toEqual({ a: ["above_ask_line"], b: [] });
  });

  it("always asks with no yes, new bank details, a stop, a repeat or zero a week", () => {
    const one = [bill("a", 10, "2027-01-08")];
    expect(plan(one, { standing: "needs_yes", allowanceMinor: null })).toEqual({
      a: ["supplier_needs_yes"],
    });
    expect(plan(one, { standing: "new_bank_details" })).toEqual({ a: ["new_bank_details"] });
    expect(plan(one, { standing: "stopped" })).toEqual({ a: ["supplier_stopped"] });
    expect(plan([bill("a", 10, "2027-01-08", true)])).toEqual({ a: ["may_be_repeat"] });
    expect(plan(one, { allowanceMinor: 0n })).toEqual({ a: ["over_week"] });
  });

  it("never lets bills that pay by themselves pass the allowance, whatever the mix", () => {
    // A small fixed generator, so a failure can be run again.
    let seed = 7;
    const next = (n: number) => (seed = (seed * 48_271) % 2_147_483_647) % n;
    for (let round = 0; round < 500; round += 1) {
      const bills = Array.from({ length: 1 + next(8) }, (_, i) =>
        bill(String(i), 1 + next(120_000), `2027-01-${String(4 + next(14)).padStart(2, "0")}`),
      );
      const paid = N(next(100_000));
      const planned = planBills({
        today: TODAY,
        standing: "approved",
        allowanceMinor: N(150_000),
        askAboveMinor: null,
        paidByWeek: new Map([[TODAY, paid]]),
        bills,
      });
      const totals = new Map<string, bigint>([[TODAY, paid]]);
      for (const p of planned) {
        if (p.askBecause.length > 0) continue;
        const week = mondayOf(p.payOn);
        const amount = bills.find((b) => b.id === p.id)?.amountMinor ?? 0n;
        totals.set(week, (totals.get(week) ?? 0n) + amount);
      }
      for (const total of totals.values()) expect(total <= N(150_000)).toBe(true);
    }
  });
});
