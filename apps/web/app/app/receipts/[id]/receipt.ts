import type { PaymentDetailResponse } from "@ase/contracts";

/**
 * Screen 24's words, kept apart from the page so they can be tested. Nothing
 * here decides anything: it only reads what the API already said.
 */

/** Receipts are shown in Nigerian time, the zone the product is built for (unit 58). */
export const RECEIPT_ZONE = "Africa/Lagos";
const ZONE_WORD = "WAT";

/** The eight checks the rules run on every payment, in the order the engine runs them. */
export const EIGHT_CHECKS = [
  ["agent_active", "Agent was switched on"],
  ["mandate_active", "Its mandate was in force"],
  ["single_payment_cap", "Under the one-payment limit"],
  ["period_budget", "Inside the budget"],
  ["payee_allowed", "Payee is allowed"],
  ["velocity", "Not too many payments in an hour"],
  ["time_window", "Inside the allowed hours"],
  ["approval_threshold", "Right people approved"],
] as const;

export type CheckState = "pass" | "review" | "block" | "missing";

export interface ShownCheck {
  readonly rule: string;
  readonly label: string;
  readonly state: CheckState;
  /** What the rules said, in their words, or null when nothing was recorded. */
  readonly message: string | null;
}

const PARTS = new Intl.DateTimeFormat("en-GB", {
  timeZone: RECEIPT_ZONE,
  year: "2-digit",
  month: "2-digit",
});

/**
 * "AS-2612-0431": the month the payment was asked for, then the receipt's
 * place in the workspace chain. The chain place is what makes it unique; the
 * month only helps a person find it.
 */
export function receiptNumber(seq: string, createdAtIso: string): string {
  const d = new Date(createdAtIso);
  const place = seq.padStart(4, "0");
  if (Number.isNaN(d.getTime())) return `AS-${place}`;
  const parts = PARTS.formatToParts(d);
  const yy = parts.find((p) => p.type === "year")?.value ?? "";
  const mm = parts.find((p) => p.type === "month")?.value ?? "";
  return `AS-${yy}${mm}-${place}`;
}

/** The eight checks from the rules' own decision. A check that is not there says so. */
export function eightChecks(detail: Pick<PaymentDetailResponse, "decisions">): ShownCheck[] {
  const engine = detail.decisions.find((d) => d.decidedBy === "engine");
  return EIGHT_CHECKS.map(([rule, label]) => {
    const c = engine?.checks.find((x) => x.rule === rule);
    return c === undefined
      ? { rule, label, state: "missing", message: null }
      : { rule, label, state: c.outcome, message: c.message };
  });
}

/** "3b9e…71c0": enough of a hash to compare by eye. */
export function shortHash(hash: string): string {
  return hash.length <= 10 ? hash : `${hash.slice(0, 4)}…${hash.slice(-4)}`;
}

/** "21 Dec 2026, 14:05 WAT". */
export function receiptTime(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  const text = new Intl.DateTimeFormat("en-GB", {
    timeZone: RECEIPT_ZONE,
    day: "numeric",
    month: "short",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).format(d);
  return `${text} ${ZONE_WORD}`;
}

/** When the money went: the attempt that succeeded, if there was one. */
export function paidAt(detail: Pick<PaymentDetailResponse, "attempts">): string | null {
  const ok = detail.attempts.filter((a) => a.status === "succeeded");
  return ok.at(-1)?.at ?? null;
}

const RAIL: Record<string, string> = {
  card: "Card",
  transfer: "Bank transfer",
  bill: "Bill payment",
};

/** "Bank transfer through Moniepoint, sandbox". */
export function railWords(rail: string, provider: string | null, mode: "sandbox" | "live"): string {
  const base = RAIL[rail] ?? rail;
  const through = provider === null ? "" : ` through ${providerWords(provider)}`;
  return `${base}${through}${mode === "sandbox" ? ", sandbox" : ""}`;
}

function providerWords(provider: string): string {
  const word = provider.replace(/[_-]+/g, " ").trim();
  return word.length === 0 ? provider : word.charAt(0).toUpperCase() + word.slice(1);
}

export type SealWords = { holds: true; text: string } | { holds: false; text: string };

/** The answer to "Verify seal", in words. */
export function sealWords(r: {
  ok: boolean;
  entries: number | null;
  problem: { detail: string } | null;
}): SealWords {
  if (r.ok) {
    const n = r.entries ?? 0;
    return {
      holds: true,
      text: `The seal holds: ${n} ${n === 1 ? "entry" : "entries"}, every hash, link and signature checked.`,
    };
  }
  return { holds: false, text: `The seal does not hold. ${r.problem?.detail ?? ""}`.trim() };
}
