/**
 * Words for screen 49, the people. Pure, so they are tested without a browser.
 * The rules live in the API (ADR 0016, rules 5, 6 and 9); these only explain
 * them and keep the form from offering what the API would refuse.
 */
import type { v1 } from "@ase/contracts";

export type Role = v1.Role;

export const ROLE_WORDS: Record<Role, { readonly name: string; readonly does: string }> = {
  owner: { name: "Owner", does: "Does everything, including people, rules and pausing." },
  approver: { name: "Approver", does: "Approves payments up to their limit." },
  payer: { name: "Payer", does: "Prepares payments and manages payees." },
  finance_viewer: { name: "Finance viewer", does: "Sees payments and receipts. Changes nothing." },
  developer: { name: "Developer", does: "Works in the sandbox. Can't see payments." },
};

const ALL: readonly Role[] = ["owner", "approver", "payer", "finance_viewer", "developer"];

/** A household has one owner and at most one approver, no other roles (rule 9). */
export function rolesFor(audience: v1.Audience | null): readonly Role[] {
  return audience === "household" ? ["owner", "approver"] : ALL;
}

/** Whole naira as typed ("250,000" or "₦250000") to kobo, or null. */
export function limitToMinor(typed: string): string | null {
  const t = typed.replace(/[\s,₦]/g, "");
  return /^[1-9][0-9]{0,11}$/.test(t) ? `${t}00` : null;
}

/** Kobo back to the whole naira a person typed, for the form: "25000000" -> "250,000". */
export function minorToTyped(minor: string): string {
  if (!/^[0-9]+$/.test(minor)) return "";
  const whole = minor.length > 2 ? minor.slice(0, -2) : "0";
  return BigInt(whole).toLocaleString("en-NG");
}

/** "Ada Obi", or the email for someone with no name, or "Someone" when neither shows. */
export function personLabel(m: { readonly name: string | null; readonly email: string | null }) {
  const name = m.name?.trim();
  if (name !== undefined && name !== "") return name;
  return m.email ?? "Someone";
}

/** "AO" for the avatar circle. */
export function initials(label: string): string {
  const words = label
    .replace(/@.*/, "")
    .split(/[\s._-]+/)
    .filter(Boolean);
  const first = words[0]?.[0] ?? "?";
  const second = words.length > 1 ? (words[words.length - 1]?.[0] ?? "") : "";
  return (first + second).toUpperCase();
}

/** "in 6 days", "tomorrow", "today" or "expired", for an invitation. */
export function expiresIn(iso: string, nowMs: number): string {
  const at = Date.parse(iso);
  if (Number.isNaN(at) || at <= nowMs) return "expired";
  const days = Math.floor((at - nowMs) / 86_400_000);
  if (days === 0) return "today";
  if (days === 1) return "tomorrow";
  return `in ${days} days`;
}
