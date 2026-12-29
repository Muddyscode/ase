import { describe, expect, it } from "vitest";
import { parseQuietHours, readSetupLimits } from "./setup-limits";

const answers = {
  powerMode: "within_limits",
  perPaymentCap: "2500000",
  dailyCap: "10000000",
  categories: ["suppliers", "staff_advances"],
};
const read = (over: Record<string, string | string[] | boolean> = {}) =>
  readSetupLimits("business", { ...answers, ...over });
const limits = (over: Record<string, string | string[] | boolean> = {}) => {
  const out = read(over);
  if (out.kind !== "limits") throw new Error(JSON.stringify(out));
  return out.limits;
};

describe("reading the limits typed at setup", () => {
  it("turns the caps into a day's budget and one payment's cap", () => {
    const l = limits();
    expect(l.period).toBe("day");
    expect(l.budget.minor).toBe(10_000_000n);
    expect(l.singleCap.minor).toBe(2_500_000n);
    expect(l.threshold.minor).toBe(2_500_000n);
    expect(l.window).toBeNull();
    expect(l.purpose).toBe("Pay for suppliers, staff advances");
  });

  it("uses a household's weekly cap", () => {
    const out = readSetupLimits("household", {
      powerMode: "routine_bills",
      perPaymentCap: "100000",
      weeklyCap: "500000",
    });
    expect(out).toMatchObject({ kind: "limits", limits: { period: "week" } });
  });

  it("asks every time, or above the line the owner drew, but never past the cap", () => {
    expect(limits({ powerMode: "ask_every_time", approveAbove: "100000" }).threshold.minor).toBe(
      0n,
    );
    expect(limits({ approveAbove: "100000" }).threshold.minor).toBe(100_000n);
    expect(limits({ approveAbove: "9000000" }).threshold.minor).toBe(2_500_000n);
  });

  it("opens outside the quiet hours, across midnight or up to it", () => {
    const window = (quietHours: string) => limits({ quietHours }).window;
    expect(window("22:00 to 07:00")).toMatchObject({ startMinute: 420, endMinute: 1320 });
    expect(window("13:00-14:30")).toMatchObject({ startMinute: 870, endMinute: 780 });
    expect(window("00:00 to 06:00")).toMatchObject({ startMinute: 360, endMinute: 1440 });
  });

  it("refuses what it can't read, rather than leaving a limit out", () => {
    expect(read({ quietHours: "at night" })).toMatchObject({
      kind: "invalid",
      field: "quietHours",
    });
    expect(read({ perPaymentCap: "25,000" })).toMatchObject({ field: "perPaymentCap" });
    expect(read({ perPaymentCap: "20000000" })).toMatchObject({ field: "perPaymentCap" });
    expect(readSetupLimits("founder", { perPaymentCap: "100" })).toMatchObject({
      field: "dailyCap",
    });
  });

  it("writes nothing when no caps were given", () => {
    expect(readSetupLimits("founder", { team: "2-10" })).toEqual({ kind: "none" });
  });

  it("reads two different times only", () => {
    expect(parseQuietHours("9:05 to 17:00")).toEqual({ from: 545, to: 1020 });
    for (const bad of ["", "22:00", "24:00 to 06:00", "22:00 to 22:00", "22:60 to 06:00"]) {
      expect(parseQuietHours(bad)).toBeNull();
    }
  });
});
