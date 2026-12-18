import type { v1 } from "@ase/contracts";

/** Who a workspace is for, in the words onboarding used (screen 39). */
export const AUDIENCE_WORDS: Record<v1.Audience, { readonly name: string; readonly says: string }> =
  {
    founder: {
      name: "A founder",
      says: "Runway first: what the company spends and how long it lasts.",
    },
    business: { name: "A business", says: "A payments desk: people prepare, approvers decide." },
    household: {
      name: "Me and my household",
      says: "Bills and family payments, with one other person.",
    },
  };

export const AUDIENCE_ORDER: readonly v1.Audience[] = ["founder", "business", "household"];

/** A workspace name: trimmed, 1 to 80 characters, no line breaks. Null when it can't be used. */
export function cleanName(typed: string): string | null {
  const name = typed.replace(/\s+/g, " ").trim();
  return name.length >= 1 && name.length <= 80 ? name : null;
}

/** "2026-12-01" -> "December 2026". Read as a calendar day, so no time zone moves it. */
export function monthName(period: string): string {
  const m = /^(\d{4})-(\d{2})-\d{2}$/.exec(period);
  if (m === null) return period;
  const names = [
    "January",
    "February",
    "March",
    "April",
    "May",
    "June",
    "July",
    "August",
    "September",
    "October",
    "November",
    "December",
  ];
  const i = Number(m[2]) - 1;
  return i >= 0 && i < 12 ? `${names[i]} ${m[1]}` : period;
}
