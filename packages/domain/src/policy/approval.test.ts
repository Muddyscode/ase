import { describe, expect, it } from "vitest";
import { instant } from "../time/instant";
import { checkAnswer, nextStep, type Answerer, type HeldPayment } from "./approval";

const MAX = 500_000_000n; // ₦5,000,000
const now = instant(Date.UTC(2026, 11, 2, 11, 0));
const owner: Answerer = { userId: "o", role: "owner", limitMinor: null };
const approver: Answerer = { userId: "a", role: "approver", limitMinor: 100_000_000n };
const pay = (naira: bigint | null, over: Partial<HeldPayment> = {}): HeldPayment => ({
  nairaMinor: naira,
  preparedBy: null,
  answers: [],
  ...over,
});
const check = (
  payment: HeldPayment,
  answerer: Answerer,
  answer: "approve" | "decline" = "approve",
  signedInAt: number | null = now,
) =>
  checkAnswer({
    payment,
    answerer,
    answer,
    singleApproverMaxMinor: MAX,
    signedInAt: signedInAt === null ? null : instant(signedInAt),
    now,
  });

describe("who may answer a held payment", () => {
  it("one approver within their limit completes a payment up to the maximum", () => {
    expect(check(pay(50_000_000n), approver)).toEqual({ kind: "ok", step: 1, completes: true });
  });

  it("refuses the person who prepared it, in any role (rule 7)", () => {
    expect(check(pay(1n, { preparedBy: "o" }), owner)).toEqual({
      kind: "refused",
      why: "prepared_it",
    });
    expect(check(pay(1n, { preparedBy: "o" }), owner, "decline")).toMatchObject({
      why: "prepared_it",
    });
  });

  it("a bill: whoever recorded it doesn't answer, except an owner below the two-person line", () => {
    const bill = (recordedBy: string, supplierStopped = false) => ({
      bill: { recordedBy, supplierStopped },
    });
    expect(check(pay(1n, bill("a")), approver)).toEqual({ kind: "refused", why: "recorded_it" });
    expect(check(pay(1n, bill("a")), approver, "decline")).toMatchObject({ why: "recorded_it" });
    expect(check(pay(MAX, bill("o")), owner)).toEqual({ kind: "ok", step: 1, completes: true });
    expect(check(pay(MAX + 1n, bill("o")), owner)).toMatchObject({ why: "recorded_it" });
    expect(check(pay(1n, bill("x")), approver)).toMatchObject({ kind: "ok" });
    // A stopped supplier is not approved, but a no is still taken.
    expect(check(pay(1n, bill("x", true)), approver)).toMatchObject({ why: "supplier_stopped" });
    expect(check(pay(1n, bill("x", true)), approver, "decline")).toMatchObject({ kind: "ok" });
  });

  it("refuses an approver above their limit, but lets them decline (rule 8)", () => {
    expect(check(pay(200_000_000n), approver)).toMatchObject({ why: "above_limit" });
    expect(check(pay(200_000_000n), approver, "decline")).toMatchObject({ kind: "ok", step: 1 });
  });

  it("above the maximum: the owner first, then a second person (rule 11)", () => {
    const big = { ...approver, limitMinor: 900_000_000n };
    expect(check(pay(600_000_000n), big)).toMatchObject({ why: "owner_first" });
    expect(check(pay(600_000_000n), owner)).toEqual({ kind: "ok", step: 1, completes: false });
    const afterOwner = pay(600_000_000n, {
      answers: [{ userId: "o", step: 1, answer: "approve" }],
    });
    expect(check(afterOwner, owner)).toMatchObject({ why: "already_answered" });
    expect(check(afterOwner, big)).toEqual({ kind: "ok", step: 2, completes: true });
    expect(nextStep(afterOwner, MAX)).toEqual({ kind: "open", step: 2, ownerOnly: false });
  });

  it("above ₦5,000,000 the sign-in must be under 15 minutes old (rule 18)", () => {
    const old = now - 16 * 60 * 1000;
    expect(check(pay(600_000_000n), owner, "approve", old)).toMatchObject({ why: "fresh_sign_in" });
    expect(check(pay(600_000_000n), owner, "approve", null)).toMatchObject({
      why: "fresh_sign_in",
    });
    expect(check(pay(600_000_000n), owner, "decline", old)).toMatchObject({ kind: "ok" });
    expect(check(pay(500_000_000n), owner, "approve", old)).toMatchObject({ kind: "ok" });
  });

  it("a dollar payment with no locked price can't be approved; a declined one is over", () => {
    expect(check(pay(null), owner)).toMatchObject({ why: "no_price" });
    expect(check(pay(null), approver)).toMatchObject({ why: "no_price" });
    // Its size is unknown, so any approver may turn it down at step 1 (0023).
    expect(check(pay(null), approver, "decline")).toEqual({
      kind: "ok",
      step: 1,
      completes: false,
    });
    const declined = pay(1n, { answers: [{ userId: "x", step: 1, answer: "decline" }] });
    expect(check(declined, owner)).toMatchObject({ why: "declined" });
    expect(check(pay(1n), { userId: "p", role: "payer", limitMinor: null })).toMatchObject({
      why: "not_an_approver",
    });
  });
});
