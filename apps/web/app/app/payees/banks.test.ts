import { describe, expect, it } from "vitest";
import { accountNumberFrom, bankCodeFrom, bankName, OTHER_BANK, payeeStatus } from "./banks";

const NOW = Date.parse("2026-12-18T12:00:00Z");

describe("bankName", () => {
  it("names a listed bank and labels the rest by code", () => {
    expect(bankName("058")).toBe("GTBank");
    expect(bankName("50515")).toBe("Bank 50515");
  });
});

describe("bankCodeFrom", () => {
  it("takes the picked bank, or the typed code for Other", () => {
    expect(bankCodeFrom("044", "")).toBe("044");
    expect(bankCodeFrom(OTHER_BANK, " 50515 ")).toBe("50515");
  });
  it("refuses what the API would refuse", () => {
    expect(bankCodeFrom(OTHER_BANK, "12")).toBeNull();
    expect(bankCodeFrom(OTHER_BANK, "1234567")).toBeNull();
    expect(bankCodeFrom("", "")).toBeNull();
    expect(bankCodeFrom(OTHER_BANK, "05a")).toBeNull();
  });
});

describe("accountNumberFrom", () => {
  it("keeps ten digits, ignoring spaces and dashes", () => {
    expect(accountNumberFrom("0123 456-789")).toBe("0123456789");
  });
  it("refuses anything else", () => {
    expect(accountNumberFrom("012345678")).toBeNull();
    expect(accountNumberFrom("01234567890")).toBeNull();
    expect(accountNumberFrom("01234x6789")).toBeNull();
  });
});

describe("payeeStatus", () => {
  const past = "2026-12-17T12:00:00Z";
  const future = "2026-12-19T09:30:00Z";

  it("is ready once cooling off has ended and nothing is held", () => {
    expect(payeeStatus({ activeFrom: past, holdUntil: null }, NOW)).toMatchObject({
      tone: "paid",
      words: "Ready",
    });
  });
  it("says when a new payee becomes payable, in Lagos time", () => {
    expect(payeeStatus({ activeFrom: future, holdUntil: null }, NOW)).toMatchObject({
      tone: "wait",
      words: "Ready 19 Dec, 10:30",
    });
  });
  it("puts a bank detail hold first", () => {
    expect(payeeStatus({ activeFrom: future, holdUntil: future }, NOW)).toMatchObject({
      tone: "blocked",
      words: "On hold until 19 Dec, 10:30",
    });
  });
  it("ignores a hold that has passed", () => {
    expect(payeeStatus({ activeFrom: past, holdUntil: past }, NOW).tone).toBe("paid");
  });
});
