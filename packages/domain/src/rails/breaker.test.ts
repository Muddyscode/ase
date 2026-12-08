import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { instant, type Instant } from "../time/instant";
import {
  BREAKER_OPEN_MS,
  BREAKER_TRIAL_TIMEOUT_MS,
  CLOSED,
  isBreakerOpen,
  recordCall,
  requestCall,
  type BreakerState,
} from "./breaker";

const T0 = 1_800_000_000_000;
const at = (ms: number): Instant => instant(T0 + ms);

const failTimes = (state: BreakerState, times: number[]): BreakerState =>
  times.reduce((s, t) => recordCall(s, "failure", at(t)), state);

describe("breaker", () => {
  it("opens on the fifth failure within 60 s, and not on the fourth", () => {
    const four = failTimes(CLOSED, [0, 10_000, 20_000, 30_000]);
    expect(four.kind).toBe("closed");
    expect(requestCall(four, at(30_001)).allowed).toBe(true);
    const five = recordCall(four, "failure", at(59_999));
    expect(five).toEqual({ kind: "open", until: at(59_999 + BREAKER_OPEN_MS) });
    expect(requestCall(five, at(60_000)).allowed).toBe(false);
  });

  it("forgets failures older than 60 s", () => {
    const spread = failTimes(CLOSED, [0, 20_000, 40_000, 60_000, 80_000]);
    expect(spread.kind).toBe("closed");
  });

  it("allows exactly one trial after 30 s; success closes, failure re-opens", () => {
    const open = failTimes(CLOSED, [0, 1, 2, 3, 4]);
    expect(requestCall(open, at(4 + BREAKER_OPEN_MS - 1)).allowed).toBe(false);
    const first = requestCall(open, at(4 + BREAKER_OPEN_MS));
    expect(first).toMatchObject({ allowed: true, trial: true });
    const second = requestCall(first.next, at(4 + BREAKER_OPEN_MS + 1));
    expect(second.allowed).toBe(false);
    expect(isBreakerOpen(first.next, at(4 + BREAKER_OPEN_MS + 1))).toBe(true);

    expect(recordCall(first.next, "ok", at(40_000))).toEqual(CLOSED);
    expect(recordCall(first.next, "failure", at(40_000))).toEqual({
      kind: "open",
      until: at(40_000 + BREAKER_OPEN_MS),
    });
  });

  it("frees a trial that never reported back", () => {
    const open = failTimes(CLOSED, [0, 1, 2, 3, 4]);
    const trial = requestCall(open, at(BREAKER_OPEN_MS + 4));
    const later = requestCall(trial.next, at(BREAKER_OPEN_MS + 4 + BREAKER_TRIAL_TIMEOUT_MS));
    expect(later).toMatchObject({ allowed: true, trial: true });
  });

  it("never hands out two trials at once, whatever the order of events", () => {
    const event = fc.oneof(
      fc.record({ kind: fc.constant("ask" as const), gap: fc.integer({ min: 0, max: 40_000 }) }),
      fc.record({
        kind: fc.constantFrom("ok" as const, "failure" as const),
        gap: fc.integer({ min: 0, max: 40_000 }),
      }),
    );
    fc.assert(
      fc.property(fc.array(event, { maxLength: 60 }), (events) => {
        let state: BreakerState = CLOSED;
        let now = 0;
        let outstandingTrialAt: number | null = null;
        for (const e of events) {
          now += e.gap;
          if (e.kind === "ask") {
            const p = requestCall(state, at(now));
            if (p.trial) {
              // A trial is only handed out when no other is live.
              const live =
                outstandingTrialAt !== null && now - outstandingTrialAt < BREAKER_TRIAL_TIMEOUT_MS;
              expect(live).toBe(false);
              outstandingTrialAt = now;
            }
            state = p.next;
          } else {
            state = recordCall(state, e.kind, at(now));
            if (state.kind !== "half_open") outstandingTrialAt = null;
          }
        }
      }),
      { numRuns: 500 },
    );
  });
});
