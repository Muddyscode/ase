/** A scriptable IntentChecker for API tests: CI never calls Claude. */
import type { IntentChecker, IntentQuestion } from "@ase/application";
import type { IntentCheck } from "@ase/domain";

export interface FakeChecker extends IntentChecker {
  calls: number;
  questions: IntentQuestion[];
  answer: IntentCheck;
  /** Awaited before answering; replace to hold a check open. */
  gate: () => Promise<void>;
}

export function fakeChecker(): FakeChecker {
  const fake: FakeChecker = {
    calls: 0,
    questions: [],
    answer: {
      result: "consistent",
      reason: "Fits the purpose.",
      model: "fake-model",
      cached: false,
    },
    gate: () => Promise.resolve(),
    async check(question) {
      fake.calls += 1;
      fake.questions.push(question);
      await fake.gate();
      return fake.answer;
    },
  };
  return fake;
}
