/**
 * What a model call costs, in micro-dollars (millionths of a US dollar), so
 * sums stay whole numbers (ADR 0015, rule 15). Prices per million tokens,
 * from each provider's price list; one place to change.
 */
const PRICES: Record<string, { readonly input: number; readonly output: number }> = {
  // $0.10 input, $0.50 output per million tokens: micro-dollars per token.
  "claude-haiku-5-5": { input: 0.1, output: 0.5 },
  // Google's paid price, $0.30 and $2.50 (price list, 2 January 2027). Calls on
  // the free plan cost nothing, but counting them keeps the monthly limit
  // working, and the figure right on the day the plan changes (ADR 0022).
  "gemini-3.5-flash-lite": { input: 0.3, output: 2.5 },
};

/**
 * Haiku 5.5 costs more for a prompt over 100K tokens: $0.50 input and $2.50
 * output per million (skill price table, 18 Dec 2026). A long paper can pass
 * that. Whether the higher price covers the whole call or only the part over
 * 100K is not confirmed, so the whole call is priced high: the cap is reached
 * a little early rather than late (unit 30, decision 1).
 */
const LONG_PROMPT_TOKENS = 100_000;
const LONG_PRICES: Record<string, { readonly input: number; readonly output: number }> = {
  "claude-haiku-5-5": { input: 0.5, output: 2.5 },
};

/**
 * The price row for a model. Google may answer with a longer name for the same
 * model, so any Gemini name is priced as the one Àṣẹ uses. Other unknown names
 * are priced as Haiku 5.5 (ADR 0007, A3).
 */
const pricedAs = (model: string): string => {
  if (PRICES[model] !== undefined) return model;
  return model.startsWith("gemini-") ? "gemini-3.5-flash-lite" : "claude-haiku-5-5";
};

export function claudeCostMicroUsd(
  model: string,
  inputTokens: number,
  outputTokens: number,
): number {
  const known = pricedAs(model);
  const long = inputTokens > LONG_PROMPT_TOKENS ? LONG_PRICES[known] : undefined;
  const price = long ?? PRICES[known]!;
  const cost = Math.max(0, inputTokens) * price.input + Math.max(0, outputTokens) * price.output;
  return Math.max(0, Math.ceil(cost - 1e-9));
}
