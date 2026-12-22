/**
 * The consent screen's own rules (ADR 0019 (a), unit 60 rule 4). The API
 * checks every one of them again; these only save the person a trip.
 */

const REQUEST_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** The highest monthly budget an agent can be given here: $10,000. */
export const MAX_BUDGET_CENTS = 1_000_000n;

export function isRequestId(raw: string | null | undefined): raw is string {
  return typeof raw === "string" && REQUEST_ID.test(raw);
}

/** The page's own address, so signing in brings the person back to it. */
export function consentPath(requestId: string): string {
  return `/oauth/consent?request=${requestId.toLowerCase()}`;
}

/**
 * Whole dollars and cents as typed ("50", "1,250.5", "$75.00") to cents.
 * Null when it isn't an amount above zero.
 */
export function dollarsToCents(raw: string): bigint | null {
  const t = raw.trim().replace(/^\$/, "").replace(/,/g, "");
  const m = /^(\d{1,9})(?:\.(\d{1,2}))?$/.exec(t);
  if (m === null) return null;
  const cents = BigInt(m[1] ?? "0") * 100n + BigInt((m[2] ?? "").padEnd(2, "0") || "0");
  return cents > 0n ? cents : null;
}

/** Cents as the field shows them: "100" or "12.50". */
export function centsToDollars(cents: bigint): string {
  const whole = cents / 100n;
  const rest = cents % 100n;
  return rest === 0n ? whole.toString() : `${whole}.${rest.toString().padStart(2, "0")}`;
}

export type LimitsCheck =
  | { readonly ok: true; readonly budgetCents: bigint; readonly capCents: bigint }
  | { readonly ok: false; readonly field: "budget" | "cap"; readonly message: string };

export function checkLimits(budgetRaw: string, capRaw: string): LimitsCheck {
  const budgetCents = dollarsToCents(budgetRaw);
  if (budgetCents === null) {
    return { ok: false, field: "budget", message: "Give a monthly budget in dollars, like 100." };
  }
  if (budgetCents > MAX_BUDGET_CENTS) {
    return { ok: false, field: "budget", message: "The monthly budget can be up to $10,000 here." };
  }
  const capCents = dollarsToCents(capRaw);
  if (capCents === null) {
    return { ok: false, field: "cap", message: "Give a most-per-payment amount in dollars." };
  }
  if (capCents > budgetCents) {
    return {
      ok: false,
      field: "cap",
      message: "One payment can't be more than the month's budget.",
    };
  }
  return { ok: true, budgetCents, capCents };
}

/** What each scope lets the app do, in the person's words. */
export const SCOPE_WORDS = {
  "payments:create": "Ask to pay, within the limits below",
  "receipts:read": "Read the receipts of its own payments",
} as const;

/** What it can never do, whatever it asks for (rule 3). */
export const NEVER_WORDS = [
  "Approve a payment",
  "Add payees or change limits",
  "See other agents' payments",
] as const;
