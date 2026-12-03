/**
 * Decision outcomes and how they combine (blueprint section 3: "block beats
 * review, and review beats approve"). Unit 6 merges the LLM, anomaly and FX
 * checks through the same function, so nothing can ever loosen a decision.
 */
export const OUTCOMES = ["approve", "review", "block"] as const;
export type Outcome = (typeof OUTCOMES)[number];

const RANK: Readonly<Record<Outcome, number>> = { approve: 0, review: 1, block: 2 };

/** The strictest of the given outcomes; approve when given none. */
export function strictest(...outcomes: readonly Outcome[]): Outcome {
  let result: Outcome = "approve";
  for (const outcome of outcomes) {
    if (RANK[outcome] > RANK[result]) result = outcome;
  }
  return result;
}

/** True when `a` is at least as strict as `b`. */
export function atLeastAsStrict(a: Outcome, b: Outcome): boolean {
  return RANK[a] >= RANK[b];
}
