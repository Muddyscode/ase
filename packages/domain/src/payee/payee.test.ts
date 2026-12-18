import { describe, expect, it } from "vitest";
import { lagos, meter, rider, WS } from "../test-support/fixtures";
import { instant } from "../time/instant";
import {
  bankChangeHoldEnds,
  bankDetails,
  payeeLabel,
  createPayee,
  InvalidPayeeError,
  isPayeeUsable,
  maskAccountNumber,
  payeeActiveFrom,
  PayeeId,
  type Payee,
} from "./payee";
import { savedPayeeAllowed, validatePayeeRules } from "./rules";

function failingField(build: () => unknown): string | null {
  try {
    build();
    return null;
  } catch (error) {
    if (error instanceof InvalidPayeeError) return error.field;
    throw error;
  }
}

describe("createPayee", () => {
  it("builds frozen bank and biller payees, trimming text and de-duplicating tags", () => {
    const p = rider({ label: "  Rider: Emeka O. ", tags: ["riders", "riders", "lekki"] });
    expect(p.label).toBe("Rider: Emeka O.");
    expect(p.tags).toEqual(["riders", "lekki"]);
    expect(Object.isFrozen(p) && Object.isFrozen(p.tags)).toBe(true);
    expect(meter().kind).toBe("biller");
  });

  const bad: Array<[string, string, () => Payee]> = [
    ["blank id", "id", () => rider({ id: PayeeId(" ") })],
    ["blank label", "label", () => rider({ label: "  " })],
    ["label over 100 characters", "label", () => rider({ label: "x".repeat(101) })],
    ["tag with a space", "tags", () => rider({ tags: ["night riders"] })],
    ["uppercase tag", "tags", () => rider({ tags: ["Riders"] })],
    ["too many tags", "tags", () => rider({ tags: Array.from({ length: 21 }, (_, i) => `t${i}`) })],
    ["nine-digit account", "accountNumber", () => rider({ accountNumber: "012345678" })],
    ["account with a letter", "accountNumber", () => rider({ accountNumber: "012345678O" })],
    ["two-digit bank code", "bankCode", () => rider({ bankCode: "58" })],
    ["blank verified name", "verifiedName", () => rider({ verifiedName: " " })],
    ["biller id with a space", "billerId", () => meter({ billerId: "ikedc prepaid" })],
    ["empty customer ref", "customerRef", () => meter({ customerRef: "" })],
    ["unknown status", "status", () => rider({ status: "pending" as "active" })],
    ["active before created", "activeFrom", () => rider({ activeFrom: lagos(2026, 10, 31) })],
    ["unknown kind", "kind", () => createPayee({ ...rider(), kind: "wallet" } as unknown as Payee)],
  ];
  it.each(bad)("rejects %s", (_name, field, build) => {
    expect(failingField(build)).toBe(field);
  });
});

describe("cooling-off", () => {
  const added = lagos(2026, 12, 2, 9);

  it("activeFrom is createdAt plus the cooling-off minutes", () => {
    expect(payeeActiveFrom(added, 1440)).toBe(lagos(2026, 12, 3, 9));
  });

  it.each([59, 0, -1, 1.5, 30 * 24 * 60 + 1])("refuses %s minutes", (minutes) => {
    expect(failingField(() => payeeActiveFrom(added, minutes))).toBe("coolingOffMinutes");
  });

  it("a payee is usable from exactly activeFrom, and never once disabled", () => {
    const p = rider({ createdAt: added, activeFrom: payeeActiveFrom(added, 60) });
    expect(isPayeeUsable(p, instant(added + 59 * 60_000))).toBe(false);
    expect(isPayeeUsable(p, instant(added + 60 * 60_000))).toBe(true);
    expect(isPayeeUsable(rider({ status: "disabled" }), lagos(2027, 1, 1))).toBe(false);
  });
});

it("masks all but the last four digits of an account number", () => {
  expect(maskAccountNumber("0123456789")).toBe("******6789");
});

describe("payee rules", () => {
  it("allows by id or by tag, and nothing else", () => {
    const rule = { payeeIds: [PayeeId("payee_meter")], tags: ["riders"] };
    expect(savedPayeeAllowed(rule, rider())).toBe(true);
    expect(savedPayeeAllowed(rule, meter())).toBe(true);
    expect(savedPayeeAllowed(rule, rider({ id: PayeeId("payee_x"), tags: ["lekki"] }))).toBe(false);
  });

  const problems: Array<[string, unknown, "NGN" | "USD"]> = [
    ["no rails", {}, "USD"],
    ["unknown rail", { wire: { payeeIds: ["a"], tags: [] } }, "NGN"],
    ["card rule in a naira mandate", { card: { mode: "deny", merchants: [] } }, "NGN"],
    ["transfer rule in a dollar mandate", { transfer: { payeeIds: ["a"], tags: [] } }, "USD"],
    ["transfer rule naming nobody", { transfer: { payeeIds: [], tags: [] } }, "NGN"],
    ["transfer rule with a deny mode", { transfer: { mode: "deny", merchants: [] } }, "NGN"],
    ["bad tag", { bill: { payeeIds: [], tags: ["Power Bills"] } }, "NGN"],
    ["blank payee id", { bill: { payeeIds: [" "], tags: [] } }, "NGN"],
    [
      "everySaved that is not true",
      { transfer: { payeeIds: [], tags: [], everySaved: false } },
      "NGN",
    ],
    [
      "everySaved beside a list",
      { transfer: { payeeIds: ["a"], tags: [], everySaved: true } },
      "NGN",
    ],
  ];
  it.each(problems)("refuses %s", (_name, rules, currency) => {
    expect(() => validatePayeeRules(rules, currency)).toThrow();
  });

  it("lets the payments desk name every saved payee", () => {
    const rules = validatePayeeRules(
      { transfer: { payeeIds: [], tags: [], everySaved: true } },
      "NGN",
    );
    expect(rules.transfer?.everySaved).toBe(true);
    if (rules.transfer === undefined) throw new Error("no transfer rule");
    expect(savedPayeeAllowed(rules.transfer, rider({ id: PayeeId("payee_x"), tags: [] }))).toBe(
      true,
    );
  });

  it("keeps the payee and workspace fixtures consistent", () => {
    expect(rider().workspaceId).toBe(WS);
  });
});

describe("what a person types for a payee", () => {
  it("trims the name and keeps it to 100 characters", () => {
    expect(payeeLabel("  Ada's rider  ")).toBe("Ada's rider");
    expect(() => payeeLabel("   ")).toThrow(InvalidPayeeError);
    expect(() => payeeLabel("x".repeat(101))).toThrow(InvalidPayeeError);
    expect(payeeLabel("x".repeat(100))).toHaveLength(100);
  });

  it("takes a 3 to 6 digit bank code and a 10 digit account number", () => {
    expect(bankDetails("058", "0123456789")).toEqual({
      bankCode: "058",
      accountNumber: "0123456789",
    });
    expect(() => bankDetails("58", "0123456789")).toThrow(InvalidPayeeError);
    expect(() => bankDetails("058", "123456789")).toThrow(InvalidPayeeError);
    expect(() => bankDetails("058", 123)).toThrow(InvalidPayeeError);
  });
});

describe("bank detail change hold (rule 13)", () => {
  it("ends the ladder's hours after the change", () => {
    const at = instant(Date.UTC(2026, 11, 18, 9));
    expect(bankChangeHoldEnds(at, 24)).toBe(Date.UTC(2026, 11, 19, 9));
    expect(bankChangeHoldEnds(at, 168)).toBe(Date.UTC(2026, 11, 25, 9));
  });

  it("refuses hours that are not whole and positive", () => {
    const at = instant(0);
    expect(() => bankChangeHoldEnds(at, 0)).toThrow(InvalidPayeeError);
    expect(() => bankChangeHoldEnds(at, 1.5)).toThrow(InvalidPayeeError);
  });
});
