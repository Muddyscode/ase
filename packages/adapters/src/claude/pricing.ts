/**
 * What a Claude call costs, in micro-dollars (millionths of a US dollar), so
 * sums stay whole numbers (ADR 0015, rule 15). Prices per million tokens,
 * from Anthropic's price list for the intent model; one place to change.
 */
const PRICES: Record<string, { readonly input: number; readonly output: number }> = {
  // $0.10 input, $0.50 output per million tokens: micro-dollars per token.
  "claude-haiku-5-5": { input: 0.1, output: 0.5 },
};

/** Unknown models are priced as Haiku 5.5, the only model the check uses (ADR 0007, A3). */
export function claudeCostMicroUsd(
  model: string,
  inputTokens: number,
  outputTokens: number,
): number {
  const price = PRICES[model] ?? PRICES["claude-haiku-5-5"]!;
  const cost = Math.max(0, inputTokens) * price.input + Math.max(0, outputTokens) * price.output;
  return Math.max(0, Math.ceil(cost - 1e-9));
}
