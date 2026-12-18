import { instant } from "@ase/domain";
import { describe, expect, it } from "vitest";
import type { KeyGrant } from "../ports";
import { keyRequestRate, secondsToNextMinute, type KeyRequestCounter } from "./key-rate";

const NOW = instant(Date.UTC(2026, 11, 2, 11, 0, 15, 400));

const key = (limitRequestsPerMinute: number | null): KeyGrant => ({
  keyId: "key_a",
  environment: "live",
  scopes: ["payments:create"],
  limitPerPaymentMinor: null,
  limitPerDayMinor: null,
  limitRequestsPerMinute,
});

function counter(answers: (number | Error)[]) {
  const calls: { keyId: string; at: number }[] = [];
  const c: KeyRequestCounter = {
    count(keyId, at) {
      calls.push({ keyId, at });
      const next = answers.shift();
      if (next === undefined) throw new Error("no answer left");
      return next instanceof Error ? Promise.reject(next) : Promise.resolve(next);
    },
  };
  return { c, calls };
}

describe("secondsToNextMinute", () => {
  it("rounds up, and is never 0", () => {
    expect(secondsToNextMinute(NOW)).toBe(45);
    expect(secondsToNextMinute(instant(Date.UTC(2026, 11, 2, 11, 0, 0)))).toBe(60);
    expect(secondsToNextMinute(instant(Date.UTC(2026, 11, 2, 11, 0, 59, 999)))).toBe(1);
  });
});

describe("keyRequestRate", () => {
  it("counts nothing for a key with no limit", async () => {
    const { c, calls } = counter([]);
    const rate = keyRequestRate({ counter: c, clock: { now: () => NOW } });
    expect(await rate(key(null))).toEqual({ allowed: true });
    expect(calls).toHaveLength(0);
  });

  it("allows up to the limit, then answers when to try again", async () => {
    const { c, calls } = counter([3, 4]);
    const rate = keyRequestRate({ counter: c, clock: { now: () => NOW } });
    expect(await rate(key(3))).toEqual({ allowed: true });
    expect(await rate(key(3))).toEqual({ allowed: false, limit: 3, retryAfterSeconds: 45 });
    expect(calls).toEqual([
      { keyId: "key_a", at: NOW },
      { keyId: "key_a", at: NOW },
    ]);
  });

  it("lets the request go on when the counter fails, and says so", async () => {
    const { c } = counter([new Error("db down")]);
    const errors: unknown[] = [];
    const rate = keyRequestRate({
      counter: c,
      clock: { now: () => NOW },
      onError: (e) => errors.push(e),
    });
    expect(await rate(key(1))).toEqual({ allowed: true });
    expect(errors).toHaveLength(1);
  });
});
