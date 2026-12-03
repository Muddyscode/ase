/**
 * Shared test fixtures. Not exported from the package; imported by tests only.
 */
import { WorkspaceId } from "../ledger/ids";
import { AgentId, MandateId } from "../mandate/ids";
import { createMandate, type Mandate } from "../mandate/mandate";
import { Money } from "../money/money";
import { instant, type Instant } from "../time/instant";
import { timeWindow } from "../time/period";

export const usd = (minor: bigint) => Money.of(minor, "USD");
export const ngn = (minor: bigint) => Money.of(minor, "NGN");

/** An instant from a Lagos wall-clock time (UTC+1). */
export const lagos = (y: number, mo: number, d: number, h = 0, mi = 0): Instant =>
  instant(Date.UTC(y, mo - 1, d, h, mi) - 3_600_000);

export const WS = WorkspaceId("ws_1");
export const AGENT = AgentId("agent_1");

/** Wednesday 2 December 2026, 12:00 in Lagos: inside the default window. */
export const NOON_WEDNESDAY = lagos(2026, 12, 2, 12);

/**
 * A typical USD mandate: $500 a month, $100 per payment, review above $50,
 * Vercel and OpenAI only, 10 requests an hour, weekdays 08:00 to 20:00.
 */
export function mandate(overrides: Partial<Mandate> = {}): Mandate {
  return createMandate({
    id: MandateId("mandate_1"),
    workspaceId: WS,
    agentId: AGENT,
    version: 1,
    purpose: "Pay for hosting and model APIs for the research agent",
    currency: "USD",
    period: "month",
    periodBudget: usd(50_000n),
    singlePaymentCap: usd(10_000n),
    approvalThreshold: usd(5_000n),
    merchants: { mode: "allow", merchants: ["vercel.com", "openai.com"] },
    maxRequestsPerHour: 10,
    timeWindow: timeWindow({ days: [1, 2, 3, 4, 5], startMinute: 8 * 60, endMinute: 20 * 60 }),
    activeFrom: lagos(2026, 11, 1),
    revokedAt: null,
    ...overrides,
  });
}
