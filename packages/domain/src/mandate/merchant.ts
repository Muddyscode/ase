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

const LABEL = /^[a-z0-9-]{1,63}$/;

/**
 * A plain ASCII domain name after normalising: labels of letters, digits
 * and hyphens, no leading or trailing hyphen. Rejects ports, paths, spaces
 * and look-alike letters from other alphabets, which would otherwise slip
 * past a deny list. Checked label by label, so the cost is linear.
 */
export function isPlainDomain(normalised: string): boolean {
  if (normalised.length === 0 || normalised.length > MAX_MERCHANT_LENGTH) return false;
  return normalised
    .split(".")
    .every((label) => LABEL.test(label) && !label.startsWith("-") && !label.endsWith("-"));
}

/**
 * Whether a merchant passes the rule. The merchant is normalised first, and
 * anything that is not a plain domain name fails in both modes.
 */
export function merchantAllowed(rule: MerchantRule, merchant: string): boolean {
  const normalised = normaliseMerchant(merchant);
  if (!isPlainDomain(normalised)) return false;
  const listed = rule.merchants.includes(normalised);
  return rule.mode === "allow" ? listed : !listed;
}
