/**
 * Words for screen 59, the payees. Pure, so they are tested without a browser.
 *
 * The bank list is a start, not the source of truth: these are the 3-digit
 * codes the Central Bank gives the commercial banks, and Monnify's name check
 * uses the same codes for them. Microfinance banks and fintechs (OPay,
 * Moniepoint, Kuda and the like) have longer codes; they go in "Other bank"
 * until the API serves the provider's own list (assumption 1, unit 40).
 */

export interface Bank {
  readonly code: string;
  readonly name: string;
}

export const BANKS: readonly Bank[] = [
  { code: "044", name: "Access Bank" },
  { code: "023", name: "Citibank" },
  { code: "050", name: "Ecobank" },
  { code: "070", name: "Fidelity Bank" },
  { code: "011", name: "First Bank" },
  { code: "214", name: "FCMB" },
  { code: "058", name: "GTBank" },
  { code: "082", name: "Keystone Bank" },
  { code: "076", name: "Polaris Bank" },
  { code: "221", name: "Stanbic IBTC" },
  { code: "068", name: "Standard Chartered" },
  { code: "232", name: "Sterling Bank" },
  { code: "032", name: "Union Bank" },
  { code: "033", name: "UBA" },
  { code: "215", name: "Unity Bank" },
  { code: "035", name: "Wema Bank" },
  { code: "057", name: "Zenith Bank" },
];

export const OTHER_BANK = "other";

const BY_CODE = new Map(BANKS.map((b) => [b.code, b.name]));

/** "GTBank", or "Bank 50515" for a code not on the list. */
export function bankName(code: string): string {
  return BY_CODE.get(code) ?? `Bank ${code}`;
}

/** The bank code from the form: the picked bank, or the typed one for "Other". */
export function bankCodeFrom(picked: string, typed: string): string | null {
  const code = picked === OTHER_BANK ? typed.trim() : picked;
  return /^[0-9]{3,6}$/.test(code) ? code : null;
}

/** Ten digits, with any spaces or dashes taken out. */
export function accountNumberFrom(typed: string): string | null {
  const n = typed.replace(/[\s-]/g, "");
  return /^[0-9]{10}$/.test(n) ? n : null;
}

const LAGOS = "Africa/Lagos";

/** "18 Dec, 14:05" in Lagos time. */
export function lagosWhen(ms: number): string {
  return new Intl.DateTimeFormat("en-GB", {
    timeZone: LAGOS,
    day: "numeric",
    month: "short",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).format(ms);
}

export type PayeeTone = "paid" | "wait" | "blocked";

export interface PayeeStatus {
  readonly tone: PayeeTone;
  readonly words: string;
  readonly detail: string;
}

/**
 * Whether the agent can pay this payee now. A bank detail change is held
 * (rule 13); a new payee cools off first (ADR 0004). The API enforces both;
 * this only says so.
 */
export function payeeStatus(
  p: { readonly activeFrom: string; readonly holdUntil: string | null },
  nowMs: number,
): PayeeStatus {
  const hold = p.holdUntil === null ? Number.NaN : Date.parse(p.holdUntil);
  if (!Number.isNaN(hold) && hold > nowMs) {
    return {
      tone: "blocked",
      words: `On hold until ${lagosWhen(hold)}`,
      detail: "New bank details wait before anyone can pay them, in case the change was not real.",
    };
  }
  const active = Date.parse(p.activeFrom);
  if (!Number.isNaN(active) && active > nowMs) {
    return {
      tone: "wait",
      words: `Ready ${lagosWhen(active)}`,
      detail: "A new payee cools off before the agent can pay it.",
    };
  }
  return {
    tone: "paid",
    words: "Ready",
    detail: "The agent can pay this payee within your rules.",
  };
}
