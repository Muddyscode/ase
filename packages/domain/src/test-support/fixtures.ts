/**
 * Shared test fixtures. Not exported from the package; imported by tests only.
 */
import { WorkspaceId } from "../ledger/ids";
import { AgentId, MandateId } from "../mandate/ids";
import { createMandate, type Mandate } from "../mandate/mandate";
import { Money } from "../money/money";
import { instant, type Instant } from "../time/instant";
import { timeWindow } from "../time/period";
import {
  createPayee,
  PayeeId,
  type BankAccountPayee,
  type BillerPayee,
  type Payee,
} from "../payee/payee";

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
    payees: { card: { mode: "allow", merchants: ["vercel.com", "openai.com"] } },
    maxRequestsPerHour: 10,
    timeWindow: timeWindow({ days: [1, 2, 3, 4, 5], startMinute: 8 * 60, endMinute: 20 * 60 }),
    activeFrom: lagos(2026, 11, 1),
    revokedAt: null,
    ...overrides,
  });
}

/**
 * A naira mandate for a dispatch agent: transfers to payees tagged "riders"
 * plus one named supplier, and bills to the office meter. ₦5,000 a trip,
 * ₦200,000 a week, review above ₦4,000.
 */
export function ngnMandate(overrides: Partial<Mandate> = {}): Mandate {
  return mandate({
    currency: "NGN",
    period: "week",
    periodBudget: ngn(20_000_000n),
    singlePaymentCap: ngn(500_000n),
    approvalThreshold: ngn(400_000n),
    payees: {
      transfer: { payeeIds: [PayeeId("payee_supplier")], tags: ["riders"] },
      bill: { payeeIds: [PayeeId("payee_meter")], tags: [] },
    },
    timeWindow: null,
    ...overrides,
  });
}

/** Rider Emeka, added 1 November 2026, long past cooling-off. */
export function rider(overrides: Partial<BankAccountPayee> = {}): Payee {
  return createPayee({
    id: PayeeId("payee_emeka"),
    workspaceId: WS,
    kind: "bank_account",
    label: "Rider: Emeka O.",
    tags: ["riders"],
    bankCode: "058",
    accountNumber: "0123456789",
    verifiedName: "EMEKA OKONKWO",
    status: "active",
    createdAt: lagos(2026, 11, 1),
    activeFrom: lagos(2026, 11, 2),
    ...overrides,
  });
}

export function meter(overrides: Partial<BillerPayee> = {}): Payee {
  return createPayee({
    id: PayeeId("payee_meter"),
    workspaceId: WS,
    kind: "biller",
    label: "Office meter",
    tags: ["power"],
    billerId: "ikedc-prepaid",
    customerRef: "45012345678",
    status: "active",
    createdAt: lagos(2026, 11, 1),
    activeFrom: lagos(2026, 11, 2),
    ...overrides,
  });
}
