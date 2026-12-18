import { v1 } from "@ase/contracts";
import { describe, expect, it } from "vitest";
import {
  EMPTY,
  answer,
  approverEmails,
  back,
  chooseAudience,
  complete,
  nairaToMinor,
  next,
  problems,
  restore,
  save,
  stepsFor,
  toRequest,
  type FlowState,
} from "./flow";

function founderDone(): FlowState {
  let s = chooseAudience(EMPTY, "founder");
  s = next(s);
  for (const [k, v] of Object.entries({
    companyName: "Ledgerline",
    stage: "seed",
    teamSize: "2_10",
    monthlyCosts: ["cloud", "software_usd"],
    spendBand: "1m_5m",
    approvesToday: "me",
  }))
    s = answer(s, k, v);
  s = next(s);
  s = answer(s, "firstPayees", ["AWS", "Figma"]);
  s = next(s);
  s = answer(s, "powerMode", "within_limits");
  s = answer(s, "perPaymentCap", "50000000");
  s = answer(s, "dailyCap", "200000000");
  s = next(s);
  return answer(s, "approverEmails", [" Bola@Ledgerline.co "]);
}

describe("onboarding flow", () => {
  it("shows five steps for each kind of person, on the screens in the design", () => {
    expect(stepsFor("founder").map((s) => s.screen)).toEqual([39, 40, 43, 44, 45]);
    expect(stepsFor("business").map((s) => s.screen)).toEqual([39, 41, 43, 44, 45]);
    expect(stepsFor("household").map((s) => s.screen)).toEqual([39, 42, 43, 44, 45]);
  });

  it("does not move on until the step is answered", () => {
    expect(next(EMPTY)).toBe(EMPTY);
    const s = next(chooseAudience(EMPTY, "business"));
    expect(s.at).toBe(1);
    expect(next(s).at).toBe(1);
    expect(problems(stepsFor("business")[1]!, s.answers).map((p) => p.key)).toEqual([
      "businessName",
      "industry",
      "payers",
      "suppliers",
      "spendBand",
    ]);
  });

  it("picks categories from the founder's costs once, then keeps the person's own picks", () => {
    const s = founderDone();
    expect(s.answers["categories"]).toEqual(["cloud", "software"]);
    const changed = answer(back(back(back(s))), "categories", ["payroll"]);
    expect(next(changed).answers["categories"]).toEqual(["payroll"]);
  });

  it("starts again when the person changes who Àṣẹ is for", () => {
    const s = chooseAudience(founderDone(), "household");
    expect(s).toEqual({ audience: "household", answers: { audience: "household" }, at: 0 });
    expect(chooseAudience(s, "household")).toBe(s);
  });

  it("sends only this audience's answers, trimmed, in the shape the API takes", () => {
    const s = answer(founderDone(), "cacNumber", "RC123");
    expect(complete(s)).toBe(true);
    const req = toRequest(s);
    expect(req).not.toBeNull();
    expect(v1.onboardingRequest.safeParse(req).success).toBe(true);
    expect(req!.audience).toBe("founder");
    expect(req!.answers["cacNumber"]).toBeUndefined();
    expect(req!.answers["audience"]).toBeUndefined();
    expect(req!.answers["approverEmails"]).toEqual(["Bola@Ledgerline.co"]);
    expect(approverEmails(s.answers)).toEqual(["bola@ledgerline.co"]);
  });

  it("sends nothing until every step is answered", () => {
    expect(toRequest(chooseAudience(EMPTY, "household"))).toBeNull();
  });

  it("refuses a wrong email, a part naira and too many payees", () => {
    const step = stepsFor("founder")[4]!;
    expect(problems(step, { approverEmails: ["not an email"] })[0]?.key).toBe("approverEmails");
    const power = stepsFor("founder")[3]!;
    expect(
      problems(power, { powerMode: "within_limits", perPaymentCap: "1050", dailyCap: "0" }),
    ).toHaveLength(2);
    expect(
      problems(power, {
        powerMode: "within_limits",
        perPaymentCap: "500000",
        dailyCap: "100000",
      })[0]?.message,
    ).toMatch(/more than the cap/);
    const pay = stepsFor("founder")[2]!;
    const many = Array.from({ length: 21 }, (_, i) => `Payee ${i}`);
    expect(problems(pay, { categories: ["cloud"], firstPayees: many })[0]?.message).toMatch(/20/);
  });

  it("reads naira as people type it", () => {
    expect(nairaToMinor("25,000")).toBe("2500000");
    expect(nairaToMinor("₦ 1 500")).toBe("150000");
    expect(nairaToMinor("0")).toBeNull();
    expect(nairaToMinor("12.50")).toBeNull();
    expect(nairaToMinor("")).toBeNull();
  });

  it("picks up where the person left off, and starts fresh from anything broken", () => {
    const s = founderDone();
    expect(restore(save(s))).toEqual(s);
    expect(restore(null)).toEqual(EMPTY);
    expect(restore("{not json")).toEqual(EMPTY);
    expect(restore(JSON.stringify({ audience: "alien", answers: {}, at: 2 }))).toEqual(EMPTY);
    expect(
      restore(JSON.stringify({ audience: "household", answers: { x: { y: 1 } }, at: 2 })),
    ).toEqual(EMPTY);
    expect(restore(JSON.stringify({ audience: "household", answers: {}, at: 99 })).at).toBe(4);
  });
});
