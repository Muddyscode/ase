/**
 * Merchant rules (ADR 0003, section 2.4 and A6): an allow list or a deny
 * list, matched exactly after normalising. No wildcards, no suffix matching.
 */

/** Longest DNS name; anything longer is not a merchant we can match. */
export const MAX_MERCHANT_LENGTH = 253;
export const MAX_MERCHANTS = 500;

export type MerchantRule =
  | { readonly mode: "allow"; readonly merchants: readonly string[] }
  | { readonly mode: "deny"; readonly merchants: readonly string[] };

/**
 * Trim, lowercase, drop a leading "www." and a trailing ".".
 * "  WWW.Vercel.com. " becomes "vercel.com".
 */
export function normaliseMerchant(raw: string): string {
  let m = raw.trim().toLowerCase();
  if (m.startsWith("www.")) m = m.slice(4);
  if (m.endsWith(".")) m = m.slice(0, -1);
  return m;
}

/** Whether a merchant passes the rule. The merchant is normalised first. */
export function merchantAllowed(rule: MerchantRule, merchant: string): boolean {
  const listed = rule.merchants.includes(normaliseMerchant(merchant));
  return rule.mode === "allow" ? listed : !listed;
}
