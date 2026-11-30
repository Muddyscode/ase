import { describe, expect, it } from "vitest";
import { assertNever } from "./assert-never";

type Outcome = "approve" | "review" | "block";

function label(outcome: Outcome): string {
  switch (outcome) {
    case "approve":
      return "approved";
    case "review":
      return "needs review";
    case "block":
      return "blocked";
    default:
      return assertNever(outcome);
  }
}

describe("assertNever", () => {
  it("lets an exhaustive switch handle every member", () => {
    expect(label("approve")).toBe("approved");
    expect(label("review")).toBe("needs review");
    expect(label("block")).toBe("blocked");
  });

  it("throws when a value outside the union slips through at runtime", () => {
    const smuggled = "refund" as unknown as Outcome;
    expect(() => label(smuggled)).toThrow('Unexpected value: "refund"');
  });

  it("uses a custom message when given one", () => {
    expect(() => assertNever("x" as never, "Unknown outcome")).toThrow('Unknown outcome: "x"');
  });
});
