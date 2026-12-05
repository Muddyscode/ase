import { describe, expect, it } from "vitest";
import { idempotencyKey, submitIntentRequest } from "./index";

const card = {
  rail: "card",
  amount: { minor: "2000", currency: "USD" },
  merchant: "vercel.com",
  task: "Keep the production deploy running",
  reason: "Vercel Pro renewal for December",
};
const PAYEE = "6f1c2a7e-4b1d-4c3e-9f2a-1b2c3d4e5f60";
const { merchant: _unused, ...cardWithoutMerchant } = card;
void _unused;

describe("submitIntentRequest", () => {
  it("accepts a card payment", () => {
    expect(submitIntentRequest.safeParse(card).success).toBe(true);
  });

  it.each(["transfer", "bill"])("accepts a %s to a saved payee", (rail) => {
    const rest = cardWithoutMerchant;
    expect(
      submitIntentRequest.safeParse({
        ...rest,
        rail,
        amount: { minor: "500000", currency: "NGN" },
        payeeId: PAYEE,
      }).success,
    ).toBe(true);
  });

  it.each([
    ["a float amount", { amount: { minor: 20.5, currency: "USD" } }],
    ["a number amount", { amount: { minor: 2000, currency: "USD" } }],
    ["a decimal string", { amount: { minor: "20.00", currency: "USD" } }],
    ["zero", { amount: { minor: "0", currency: "USD" } }],
    ["a negative amount", { amount: { minor: "-5", currency: "USD" } }],
    ["a leading zero", { amount: { minor: "0100", currency: "USD" } }],
    ["19 digits", { amount: { minor: "1".repeat(19), currency: "USD" } }],
    ["an unknown currency", { amount: { minor: "100", currency: "EUR" } }],
    ["an unknown rail", { rail: "crypto" }],
    ["a typo in a field name", { ammount: "1" }],
    ["bank details on a card", { accountNumber: "0123456789" }],
    ["an empty task", { task: "   " }],
    ["a reason over 1,000 characters", { reason: "x".repeat(1001) }],
    ["no merchant", { merchant: undefined }],
  ])("refuses %s", (_name, change) => {
    expect(submitIntentRequest.safeParse({ ...card, ...change }).success).toBe(false);
  });

  it("refuses bank details on a transfer: agents name saved payees only", () => {
    const rest = cardWithoutMerchant;
    const result = submitIntentRequest.safeParse({
      ...rest,
      rail: "transfer",
      amount: { minor: "500000", currency: "NGN" },
      bankCode: "058",
      accountNumber: "0123456789",
    });
    expect(result.success).toBe(false);
  });
});

describe("idempotencyKey", () => {
  it.each(["a", "order-2026-12-05-0001", "x".repeat(255)])("accepts %s", (k) => {
    expect(idempotencyKey.safeParse(k).success).toBe(true);
  });
  it.each(["", "has space", "x".repeat(256), "tab\there", "naira-₦"])("refuses %j", (k) => {
    expect(idempotencyKey.safeParse(k).success).toBe(false);
  });
});
