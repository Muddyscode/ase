import { BILL_WAITS, instant } from "@ase/domain";
import { describe, expect, it } from "vitest";
import type { BillPayment, BillRecord } from "./ports";
import { amountWords, figureNotice, missedNotice, taskWords, waitNotice, whyPaid } from "./words";

const payment: BillPayment = {
  intentId: "i",
  status: "settled",
  madeAt: instant(0),
  live: true,
  auto: true,
  weeklyAllowanceMinor: 15_000_000n,
  weekUsedMinor: 8_500_000n,
  approvedBy: [],
};
const bill = (over: Partial<BillRecord> = {}): BillRecord => ({
  id: "b",
  supplierId: "s",
  supplierName: "Mama Nkechi Foods",
  branchId: "y",
  branchName: "Yaba",
  amountMinor: 8_500_000n,
  dueOn: "2027-01-08",
  invoiceNumber: "1042",
  status: "paid",
  repeatOf: null,
  replacesBillId: null,
  recordedBy: "tunde",
  createdAt: instant(0),
  cancelledBy: null,
  cancelledAt: null,
  closedAt: instant(0),
  regularId: null,
  waitingFor: null,
  waitingSince: null,
  limitsStopping: [],
  told: 0,
  lookAt: null,
  payment,
  attempts: 1,
  tries: [],
  ...over,
});
const people = new Map([
  ["tunde", "Tunde"],
  ["ada", "Ada"],
  ["bola", "Bola"],
]);

describe("why a bill was paid (rule 19)", () => {
  it("names the week when nobody was asked", () => {
    expect(whyPaid(bill(), people)).toBe(
      "Paid Mama Nkechi Foods ₦85,000 for invoice 1042, Yaba branch, due 8 January 2027. ₦85,000 of the ₦150,000 you allow them each week. Recorded by Tunde.",
    );
  });

  it("names who said yes, and copes with no number, no branch and people who left", () => {
    const asked = { ...payment, auto: false, approvedBy: ["ada", "bola"] };
    expect(
      whyPaid(
        bill({ payment: asked, invoiceNumber: null, branchName: null, recordedBy: "gone" }),
        people,
      ),
    ).toBe(
      "Paid Mama Nkechi Foods ₦85,000 for a bill with no invoice number, due 8 January 2027. Approved by Ada and Bola. Recorded by someone no longer here.",
    );
  });

  it("says nothing until it is paid", () => {
    expect(whyPaid(bill({ status: "open" }), people)).toBeNull();
    expect(whyPaid(bill({ status: "declined" }), people)).toBeNull();
  });
});

describe("what people are told", () => {
  it.each(BILL_WAITS)("%s: names the bill, in the space a notice has", (code) => {
    const { title, body } = waitNotice(
      bill({ limitsStopping: ["single_payment_cap"] }),
      code,
      null,
    );
    expect(title.length).toBeLessThanOrEqual(200);
    expect(body).toContain("₦85,000 to Mama Nkechi Foods for invoice 1042");
    expect(body).toMatch(/\.$/);
    expect(body).not.toMatch(/undefined|null/);
  });

  it("shows kobo only when there are some", () => {
    expect(amountWords(8_500_000n)).toBe("₦85,000");
    expect(amountWords(8_500_050n)).toBe("₦85,000.50");
  });

  it("asks for a figure, and says when the date passed", () => {
    expect(figureNotice("Eko Diesel", "Yaba", "2027-01-08").body).toContain("needs its amount");
    const regular = { supplierName: "Eko Diesel", branchName: null };
    const missed = missedNotice({ ...regular, amountMinor: null }, "2027-01-08", false);
    expect(missed.body).toContain("had no amount, so nothing was paid");
    expect(missedNotice({ ...regular, amountMinor: 5n }, "2027-01-08", true)).toEqual({
      title: "Eko Diesel's regular bills were missed",
      body: "Eko Diesel: the bills due since 8 January 2027 were not made in time, such as when the supplier agent is paused, so nothing was paid. Record each one as a bill if it is still owed.",
    });
  });

  it("the engine reads the bill's facts as the task", () => {
    expect(taskWords(bill())).toBe(
      "Pay Mama Nkechi Foods for invoice 1042, Yaba branch, due 8 January 2027.",
    );
  });
});
