/**
 * A mandate's payee rules: one per rail it allows (ADR 0004, section 2.3).
 * A rail with no rule is not allowed.
 */
import {
  MAX_MERCHANTS,
  isPlainDomain,
  normaliseMerchant,
  type MerchantRule,
} from "../mandate/merchant";
import type { Currency } from "../money/currency";
import { MAX_SAVED_PAYEES_IN_RULE, MAX_TAGS, validTags, type Payee, type PayeeId } from "./payee";

/** Transfers and bills: allow only. No deny lists for money that cannot come back. */
export interface SavedPayeeRule {
  readonly payeeIds: readonly PayeeId[];
  readonly tags: readonly string[];
  /**
   * Every payee the workspace has saved, now or later. The payments desk's
   * mandate says this (ADR 0017, D1), and so do the limits an owner types at
   * setup, when no payee exists yet (ADR 0020). Only people save payees. The first payment to a new payee still needs a person (ADR 0016,
   * rule 13).
   */
  readonly everySaved?: true;
}

export interface PayeeRules {
  readonly card?: MerchantRule;
  readonly transfer?: SavedPayeeRule;
  readonly bill?: SavedPayeeRule;
}

/** Cards are dollar cards; transfers and bills move naira. */
export const RAIL_CURRENCY = { card: "USD", transfer: "NGN", bill: "NGN" } as const;

/** Thrown by validatePayeeRules; mandate.ts turns it into InvalidMandateError. */
export class PayeeRulesProblem extends Error {}

function problem(reason: string): never {
  throw new PayeeRulesProblem(reason);
}

function validMerchantRule(value: unknown): MerchantRule {
  if (typeof value !== "object" || value === null) problem("card must be an allow or deny rule");
  const { mode, merchants } = value as { mode?: unknown; merchants?: unknown };
  if (mode !== "allow" && mode !== "deny") problem('card mode must be "allow" or "deny"');
  if (!Array.isArray(merchants)) problem("card merchants must be a list");
  const list: unknown[] = merchants;
  if (list.length > MAX_MERCHANTS) problem(`at most ${MAX_MERCHANTS} merchants`);
  const normalised: string[] = [];
  for (const m of list) {
    if (typeof m !== "string") problem("every merchant must be a string");
    const n = normaliseMerchant(m);
    if (!isPlainDomain(n)) {
      problem(`merchant ${JSON.stringify(m.slice(0, 64))} is not a plain domain name`);
    }
    if (!normalised.includes(n)) normalised.push(n);
  }
  if (mode === "allow" && normalised.length === 0) {
    problem("an allow list needs at least one merchant");
  }
  return Object.freeze({ mode, merchants: Object.freeze(normalised) });
}

function validSavedRule(rail: string, value: unknown): SavedPayeeRule {
  if (typeof value !== "object" || value === null) problem(`${rail} must be a payee rule`);
  const { payeeIds, tags, everySaved } = value as {
    payeeIds?: unknown;
    tags?: unknown;
    everySaved?: unknown;
  };
  if (everySaved !== undefined && everySaved !== true) {
    problem(`${rail} everySaved can only be true`);
  }
  if (!Array.isArray(payeeIds)) problem(`${rail} payeeIds must be a list`);
  const ids: unknown[] = payeeIds;
  if (ids.length > MAX_SAVED_PAYEES_IN_RULE) {
    problem(`${rail}: at most ${MAX_SAVED_PAYEES_IN_RULE} payees`);
  }
  const outIds: PayeeId[] = [];
  for (const id of ids) {
    if (typeof id !== "string" || id.trim() === "") problem(`${rail} payee ids must be non-empty`);
    if (!outIds.includes(id as PayeeId)) outIds.push(id as PayeeId);
  }
  let outTags: readonly string[];
  try {
    outTags = validTags("tags", tags, MAX_TAGS);
  } catch (error) {
    return problem(`${rail} ${(error as Error).message}`);
  }
  if (everySaved === true) {
    if (outIds.length > 0 || outTags.length > 0) {
      problem(`${rail} names every saved payee, so it lists no payees or tags`);
    }
    return Object.freeze({ payeeIds: Object.freeze(outIds), tags: outTags, everySaved: true });
  }
  if (outIds.length === 0 && outTags.length === 0) {
    problem(`${rail} needs at least one payee or tag`);
  }
  return Object.freeze({ payeeIds: Object.freeze(outIds), tags: outTags });
}

/**
 * Validate the rules for a mandate in `currency`. At least one rail; each
 * rail only in its own currency, so a mandate keeps one currency
 * (ADR 0003, A1; ADR 0004, A3).
 */
export function validatePayeeRules(value: unknown, currency: Currency): PayeeRules {
  if (typeof value !== "object" || value === null) problem("must be an object of rail rules");
  const v = value as Record<string, unknown>;
  for (const key of Object.keys(v)) {
    if (key !== "card" && key !== "transfer" && key !== "bill") problem(`unknown rail ${key}`);
  }
  const out: { card?: MerchantRule; transfer?: SavedPayeeRule; bill?: SavedPayeeRule } = {};
  if (v["card"] !== undefined) out.card = validMerchantRule(v["card"]);
  if (v["transfer"] !== undefined) out.transfer = validSavedRule("transfer", v["transfer"]);
  if (v["bill"] !== undefined) out.bill = validSavedRule("bill", v["bill"]);
  const rails = Object.keys(out) as (keyof typeof RAIL_CURRENCY)[];
  if (rails.length === 0) problem("allow at least one rail");
  for (const rail of rails) {
    if (RAIL_CURRENCY[rail] !== currency) {
      problem(`${rail} payments are in ${RAIL_CURRENCY[rail]}; this mandate is in ${currency}`);
    }
  }
  return Object.freeze(out);
}

/** Whether a saved payee is named by the rule: every one, by id, or by one of its tags. */
export function savedPayeeAllowed(rule: SavedPayeeRule, payee: Payee): boolean {
  if (rule.everySaved === true) return true;
  return rule.payeeIds.includes(payee.id) || payee.tags.some((t) => rule.tags.includes(t));
}
