import type { v1 } from "@ase/contracts";

/**
 * Developers' words (screens 29, 30, 53, 54). The API's names (scopes,
 * events, states) stay in code; people read these.
 */

export type Scope = v1.KeyItem["scopes"][number];
export type WebhookEvent = v1.WebhookEndpoint["events"][number];

export const SCOPE_WORDS: Record<Scope, { readonly name: string; readonly does: string }> = {
  "payments:create": { name: "Ask to pay", does: "Ask àṣẹ to make a payment, inside the rules." },
  "receipts:read": { name: "Read receipts", does: "Read what was paid, and its receipt." },
  "webhooks:manage": {
    name: "Manage webhooks",
    does: "Add and turn off the addresses àṣẹ calls when a payment changes.",
  },
};

export const SCOPE_ORDER: readonly Scope[] = [
  "payments:create",
  "receipts:read",
  "webhooks:manage",
];

export const EVENT_WORDS: Record<WebhookEvent, string> = {
  "intent.approved": "Approved",
  "intent.waiting": "Waiting for a person",
  "intent.blocked": "Blocked by a rule",
  "intent.declined": "Declined by a person",
  "intent.settled": "Paid",
  "intent.failed": "Failed at the bank",
};

export const EVENT_ORDER: readonly WebhookEvent[] = [
  "intent.approved",
  "intent.waiting",
  "intent.blocked",
  "intent.declined",
  "intent.settled",
  "intent.failed",
];

export const DISABLED_WORDS: Record<NonNullable<v1.WebhookEndpoint["disabledReason"]>, string> = {
  by_person: "Turned off by a person",
  by_key: "Turned off by an agent key",
  failing: "Turned off after five deliveries in a row gave up",
};

export const DELIVERY_WORDS: Record<
  v1.WebhookDeliveryItem["state"],
  { readonly words: string; readonly chip: string }
> = {
  delivered: { words: "Delivered", chip: "mg-chip--paid" },
  pending: { words: "Trying again", chip: "mg-chip--wait" },
  dead: { words: "Gave up", chip: "mg-chip--blocked" },
};

export function isScope(v: string): v is Scope {
  return (SCOPE_ORDER as readonly string[]).includes(v);
}

export function isEvent(v: string): v is WebhookEvent {
  return (EVENT_ORDER as readonly string[]).includes(v);
}

/** Owners and developers work with keys (rule 5); others don't see them. */
export function seesKeys(role: string): boolean {
  return role === "owner" || role === "developer";
}

/** Owners manage webhooks anywhere, developers only in a sandbox workspace. */
export function managesWebhooks(role: string, mode: "sandbox" | "live"): boolean {
  return role === "owner" || (role === "developer" && mode === "sandbox");
}

/**
 * "https://hooks.example.com/ase" stays; anything else is null. Only a
 * quick first check, so the answer is in plain words: the API refuses
 * private, local and bare IP addresses itself.
 */
export function cleanUrl(typed: string): string | null {
  const t = typed.trim();
  if (t.length === 0 || t.length > 2000) return null;
  try {
    const u = new URL(t);
    return u.protocol === "https:" && u.hostname.includes(".") ? u.toString() : null;
  } catch {
    return null;
  }
}

/** "7 Jan 2027" */
export function day(iso: string): string {
  return new Date(iso).toLocaleDateString("en-GB", {
    day: "numeric",
    month: "short",
    year: "numeric",
    timeZone: "Africa/Lagos",
  });
}
