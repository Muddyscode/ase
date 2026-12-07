/**
 * The mock FX provider (ADR 0008, 2.4). A fixed, illustrative rate (A2), not
 * a market rate, with controls to move it, slow it or break it, like the
 * mock rails will have in Unit 8.
 */
import type { FxProvider } from "@ase/application";
import { instant, type FxRate, type Instant } from "@ase/domain";

/** N1,600.00 per dollar (A2). Sandbox data only. */
export const DEFAULT_MOCK_RATE_MICRO = 160_000_000_000n;

const NAIRA_PER_DOLLAR = /^(\d{1,7})(?:\.(\d{1,8}))?$/;

/**
 * "1600.00" (naira per dollar, up to 8 decimals) into rate_micro, with
 * strings and bigint only. Anything else is refused: a typo in .env must not
 * become a price.
 */
export function parseNairaPerDollar(text: string): bigint {
  const match = NAIRA_PER_DOLLAR.exec(text.trim());
  if (match === null) {
    throw new Error(`MOCK_FX_NGN_PER_USD must look like 1600.00, got ${JSON.stringify(text)}`);
  }
  const [, whole = "0", fraction = ""] = match;
  // rate_micro is kobo x 1,000,000 = naira x 100 x 1,000,000 = naira x 10^8,
  // so naira with exactly 8 decimals, digits run together, is rate_micro.
  const micro = BigInt(whole + fraction.padEnd(8, "0"));
  if (micro <= 0n) throw new Error("MOCK_FX_NGN_PER_USD must be more than zero");
  return micro;
}

export interface MockFxProvider extends FxProvider {
  rateMicro: bigint;
  /** "ok", or a fault to inject. */
  mode: "ok" | "throw" | "slow";
  /** How long "slow" takes, in ms. */
  slowMs: number;
  calls: number;
}

export function mockFxProvider(
  options: { rateMicro?: bigint; now?: () => Instant } = {},
): MockFxProvider {
  const now = options.now ?? (() => instant(Date.now()));
  const provider: MockFxProvider = {
    rateMicro: options.rateMicro ?? DEFAULT_MOCK_RATE_MICRO,
    mode: "ok",
    slowMs: 2_000,
    calls: 0,
    async rate(): Promise<FxRate> {
      provider.calls += 1;
      if (provider.mode === "throw") throw new Error("mock FX feed is down");
      if (provider.mode === "slow") {
        await new Promise((resolve) => setTimeout(resolve, provider.slowMs));
      }
      return { rateMicro: provider.rateMicro, asOf: now(), source: "mock" };
    },
  };
  return provider;
}
