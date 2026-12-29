import { v1 } from "@ase/contracts";
import type { z } from "zod";

/**
 * Onboarding, screens 39 to 45 (spec, "Onboarding for each kind of person").
 * Pure: which steps a person sees, what each step asks, whether a step is
 * answered, and the one request sent at the end. Nothing here moves money or
 * calls the API; the answers are kept as given (ADR 0018, onboarding).
 */

export type Audience = v1.Audience;
export type StepId = "who" | "about" | "payFor" | "power" | "approves";
export type Answer = string | readonly string[] | boolean;
export type Answers = Readonly<Record<string, Answer>>;
/** Array.isArray does not narrow readonly arrays, so this does. */
export function isList(v: Answer | undefined): v is readonly string[] {
  return Array.isArray(v);
}

export type OnboardingRequest = z.infer<typeof v1.onboardingRequest>;

export interface Choice {
  readonly value: string;
  readonly label: string;
}

export type Question =
  | {
      readonly kind: "text";
      readonly key: string;
      readonly label: string;
      readonly optional?: boolean;
      readonly max: number;
    }
  | {
      readonly kind: "one";
      readonly key: string;
      readonly label: string;
      readonly choices: readonly Choice[];
    }
  | {
      readonly kind: "many";
      readonly key: string;
      readonly label: string;
      readonly choices: readonly Choice[];
      /** Fewest picks that answer the question. */
      readonly min: number;
    }
  | { readonly kind: "yesNo"; readonly key: string; readonly label: string }
  | {
      /** Naira, typed in whole naira, kept as minor units (kobo). */
      readonly kind: "naira";
      readonly key: string;
      readonly label: string;
      readonly optional?: boolean;
    }
  | {
      /** Up to 20 short lines, such as payee names or emails. */
      readonly kind: "list";
      readonly key: string;
      readonly label: string;
      readonly item: "name" | "email";
    };

export interface Step {
  readonly id: StepId;
  /** The screen number in the Figma file. */
  readonly screen: number;
  readonly title: string;
  readonly questions: readonly Question[];
}

const c = (value: string, label: string): Choice => ({ value, label });

// Placeholder bands: Michael sets the real figures.
const BUSINESS_BANDS = [
  c("under_1m", "Under ₦1 million"),
  c("1m_5m", "₦1 million to ₦5 million"),
  c("5m_20m", "₦5 million to ₦20 million"),
  c("over_20m", "Over ₦20 million"),
];
const HOUSEHOLD_BANDS = [
  c("under_200k", "Under ₦200,000"),
  c("200k_500k", "₦200,000 to ₦500,000"),
  c("500k_1m", "₦500,000 to ₦1 million"),
  c("over_1m", "Over ₦1 million"),
];

const ABOUT: Record<Audience, Step> = {
  founder: {
    id: "about",
    screen: 40,
    title: "Tell us about the company",
    questions: [
      { kind: "text", key: "companyName", label: "Company name", max: 80 },
      {
        kind: "one",
        key: "stage",
        label: "Stage",
        choices: [
          c("idea", "Idea"),
          c("pre_seed", "Pre-seed"),
          c("seed", "Seed"),
          c("series_a_plus", "Series A or later"),
        ],
      },
      {
        kind: "one",
        key: "teamSize",
        label: "Team size",
        choices: [
          c("1", "Just me"),
          c("2_10", "2 to 10"),
          c("11_50", "11 to 50"),
          c("51_plus", "51 or more"),
        ],
      },
      {
        kind: "many",
        key: "monthlyCosts",
        label: "What you pay for each month",
        min: 1,
        choices: [
          c("cloud", "Cloud"),
          c("software_usd", "Software in dollars"),
          c("contractors", "Contractors"),
          c("payroll", "Payroll"),
        ],
      },
      { kind: "one", key: "spendBand", label: "Monthly spend", choices: BUSINESS_BANDS },
      {
        kind: "one",
        key: "approvesToday",
        label: "Who approves payments today",
        choices: [
          c("me", "Me"),
          c("cofounder", "A co-founder"),
          c("finance", "A finance person"),
          c("nobody", "Nobody yet"),
        ],
      },
    ],
  },
  business: {
    id: "about",
    screen: 41,
    title: "Tell us about the business",
    questions: [
      { kind: "text", key: "businessName", label: "Business name", max: 80 },
      { kind: "text", key: "cacNumber", label: "CAC number", optional: true, max: 20 },
      { kind: "text", key: "industry", label: "Industry", max: 60 },
      {
        kind: "one",
        key: "payers",
        label: "How many people pay bills",
        choices: [c("1", "One"), c("2_5", "2 to 5"), c("6_plus", "6 or more")],
      },
      {
        kind: "one",
        key: "suppliers",
        label: "How many suppliers",
        choices: [c("under_10", "Under 10"), c("10_50", "10 to 50"), c("over_50", "Over 50")],
      },
      { kind: "one", key: "spendBand", label: "Monthly spend", choices: BUSINESS_BANDS },
      { kind: "text", key: "usesToday", label: "What you use today", optional: true, max: 200 },
    ],
  },
  household: {
    id: "about",
    screen: 42,
    title: "What should Àṣẹ handle?",
    questions: [
      {
        kind: "many",
        key: "handle",
        label: "What you want handled",
        min: 1,
        choices: [
          c("rent", "Rent"),
          c("school_fees", "School fees"),
          c("allowances", "Allowances"),
          c("utilities", "Utilities"),
          c("subscriptions", "Subscriptions"),
        ],
      },
      { kind: "one", key: "spendBand", label: "Each month", choices: HOUSEHOLD_BANDS },
      { kind: "yesNo", key: "secondApprover", label: "Should someone else approve too?" },
    ],
  },
};

const CATEGORIES: Record<Audience, readonly Choice[]> = {
  founder: [
    c("cloud", "Cloud"),
    c("software", "Software"),
    c("contractors", "Contractors"),
    c("payroll", "Payroll"),
    c("office", "Office"),
  ],
  business: [
    c("suppliers", "Suppliers"),
    c("utilities", "Utilities"),
    c("logistics", "Logistics"),
    c("staff_advances", "Staff advances"),
    c("rent", "Rent"),
  ],
  household: [
    c("family", "Family"),
    c("landlord", "Landlord"),
    c("school", "School"),
    c("utilities", "Utilities"),
    c("subscriptions", "Subscriptions"),
  ],
};

/** Categories picked for the person from what they said on the step before. */
export function suggestedCategories(audience: Audience, answers: Answers): string[] {
  const picked = (key: string): readonly string[] => {
    const v = answers[key];
    return isList(v) ? v : [];
  };
  if (audience === "founder") {
    const map: Record<string, string> = {
      cloud: "cloud",
      software_usd: "software",
      contractors: "contractors",
      payroll: "payroll",
    };
    return picked("monthlyCosts").flatMap((v) => (map[v] === undefined ? [] : [map[v]]));
  }
  if (audience === "household") {
    const map: Record<string, string> = {
      rent: "landlord",
      school_fees: "school",
      allowances: "family",
      utilities: "utilities",
      subscriptions: "subscriptions",
    };
    return picked("handle").flatMap((v) => (map[v] === undefined ? [] : [map[v]]));
  }
  return ["suppliers", "utilities"];
}

const POWER_MODES = [
  c("ask_every_time", "Ask me every time"),
  c("within_limits", "Pay within my limits"),
  c("routine_bills", "Pay routine bills and ask for new ones"),
];

function steps(audience: Audience): readonly Step[] {
  const who: Step = {
    id: "who",
    screen: 39,
    title: "Who is Àṣẹ working for?",
    questions: [
      {
        kind: "one",
        key: "audience",
        label: "Who is Àṣẹ working for?",
        choices: [
          c("founder", "A founder"),
          c("business", "A business"),
          c("household", "Me and my household"),
        ],
      },
    ],
  };
  const payFor: Step = {
    id: "payFor",
    screen: 43,
    title: "What you pay for",
    questions: [
      {
        kind: "many",
        key: "categories",
        label: "Categories",
        min: 1,
        choices: CATEGORIES[audience],
      },
      { kind: "list", key: "firstPayees", label: "First payees", item: "name" },
    ],
  };
  const cap: Question =
    audience === "household"
      ? { kind: "naira", key: "weeklyCap", label: "Weekly cap" }
      : { kind: "naira", key: "dailyCap", label: "Daily cap" };
  const power: Step = {
    id: "power",
    screen: 44,
    title: "How much power Àṣẹ gets",
    questions: [
      { kind: "one", key: "powerMode", label: "How much power", choices: POWER_MODES },
      { kind: "naira", key: "perPaymentCap", label: "Most for one payment" },
      cap,
      { kind: "text", key: "quietHours", label: "Quiet hours", optional: true, max: 40 },
    ],
  };
  const approves: Step = {
    id: "approves",
    screen: 45,
    title: "Who approves",
    questions:
      audience === "household"
        ? [
            { kind: "list", key: "approverEmails", label: "A trusted person", item: "email" },
            { kind: "naira", key: "approveAbove", label: "They approve above", optional: true },
          ]
        : [
            {
              kind: "list",
              key: "approverEmails",
              label: audience === "founder" ? "A co-founder (optional)" : "Approvers",
              item: "email",
            },
            { kind: "naira", key: "approveAbove", label: "Approvers decide above", optional: true },
            ...(audience === "business"
              ? [
                  {
                    kind: "naira",
                    key: "twoPeopleAbove",
                    label: "Two people above",
                    optional: true,
                  } as const,
                ]
              : []),
          ],
  };
  return [who, ABOUT[audience], payFor, power, approves];
}

export const STEP_ORDER: readonly StepId[] = ["who", "about", "payFor", "power", "approves"];

export function stepsFor(audience: Audience): readonly Step[] {
  return steps(audience);
}

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const NAIRA = /^[1-9]\d{0,11}$/;

/** Whole naira as typed ("25,000" or "25000") to kobo, or null. */
export function nairaToMinor(typed: string): string | null {
  const t = typed.replace(/[\s,₦]/g, "");
  return NAIRA.test(t) ? `${t}00` : null;
}

/** Two different times of day. The API reads them the same way and refuses anything else. */
function isQuietHours(typed: string): boolean {
  const m = v1.QUIET_HOURS.exec(typed);
  return m !== null && (Number(m[1]) !== Number(m[3]) || m[2] !== m[4]);
}

export type Problem = { readonly key: string; readonly message: string };

/** What stops this step from being answered; empty when it is. */
export function problems(step: Step, answers: Answers): Problem[] {
  const out: Problem[] = [];
  for (const q of step.questions) {
    const v = answers[q.key];
    switch (q.kind) {
      case "text": {
        const s = typeof v === "string" ? v.trim() : "";
        if (s === "" && q.optional !== true)
          out.push({ key: q.key, message: `Add the ${q.label.toLowerCase()}.` });
        else if (s.length > q.max)
          out.push({ key: q.key, message: `Keep it to ${q.max} characters.` });
        else if (q.key === "quietHours" && s !== "" && !isQuietHours(s))
          out.push({ key: q.key, message: "Write two times, like 22:00 to 07:00." });
        break;
      }
      case "one":
        if (typeof v !== "string" || !q.choices.some((ch) => ch.value === v))
          out.push({ key: q.key, message: "Pick one." });
        break;
      case "many": {
        const picks = isList(v) ? v : [];
        const allowed = picks.every((p) => q.choices.some((ch) => ch.value === p));
        if (!allowed || picks.length < q.min)
          out.push({
            key: q.key,
            message: q.min === 1 ? "Pick at least one." : `Pick at least ${q.min}.`,
          });
        break;
      }
      case "yesNo":
        if (typeof v !== "boolean") out.push({ key: q.key, message: "Say yes or no." });
        break;
      case "naira":
        if (v === undefined || v === "") {
          if (q.optional !== true) out.push({ key: q.key, message: "Add an amount in naira." });
        } else if (typeof v !== "string" || !/^[1-9]\d{0,11}00$/.test(v))
          out.push({ key: q.key, message: "Use a whole naira amount." });
        break;
      case "list": {
        const items = isList(v) ? v : [];
        if (items.length > 20) out.push({ key: q.key, message: "Add up to 20 for now." });
        else if (items.some((i) => i.trim() === "" || i.length > 100))
          out.push({ key: q.key, message: "Each line needs 1 to 100 characters." });
        else if (q.item === "email" && items.some((i) => !EMAIL.test(i.trim())))
          out.push({ key: q.key, message: "One of these is not an email address." });
        break;
      }
    }
  }
  // One payment can't be more than the whole day's (or week's) cap.
  const one = answers["perPaymentCap"];
  const cap = answers["dailyCap"] ?? answers["weeklyCap"];
  if (
    step.id === "power" &&
    out.length === 0 &&
    typeof one === "string" &&
    typeof cap === "string" &&
    BigInt(one) > BigInt(cap)
  ) {
    out.push({ key: "perPaymentCap", message: "One payment can't be more than the cap." });
  }
  return out;
}

export interface FlowState {
  readonly audience: Audience | null;
  readonly answers: Answers;
  /** Index into the audience's steps. */
  readonly at: number;
}

export const EMPTY: FlowState = { audience: null, answers: {}, at: 0 };

/** Moves forward only when the step is answered. */
export function next(state: FlowState): FlowState {
  if (state.audience === null) return state;
  const all = stepsFor(state.audience);
  const step = all[state.at];
  if (step === undefined || problems(step, state.answers).length > 0) return state;
  // Leaving "about" fills the categories once, so a person who comes back keeps their own picks.
  let answers = state.answers;
  if (step.id === "about" && answers["categories"] === undefined) {
    answers = { ...answers, categories: suggestedCategories(state.audience, answers) };
  }
  return { ...state, answers, at: Math.min(state.at + 1, all.length - 1) };
}

export function back(state: FlowState): FlowState {
  return { ...state, at: Math.max(0, state.at - 1) };
}

/** Choosing who Àṣẹ is for starts again, because every later question depends on it. */
export function chooseAudience(state: FlowState, audience: Audience): FlowState {
  if (state.audience === audience) return state;
  return { audience, answers: { audience }, at: 0 };
}

export function answer(state: FlowState, key: string, value: Answer): FlowState {
  if (key === "audience") return state;
  return { ...state, answers: { ...state.answers, [key]: value } };
}

/** True once every step is answered. */
export function complete(state: FlowState): boolean {
  if (state.audience === null) return false;
  return stepsFor(state.audience).every((s) => problems(s, state.answers).length === 0);
}

/** The emails to invite as approvers on the last step, trimmed and without repeats. */
export function approverEmails(answers: Answers): string[] {
  const v = answers["approverEmails"];
  const list = isList(v) ? v : [];
  return [...new Set(list.map((e) => e.trim().toLowerCase()).filter((e) => e !== ""))];
}

/**
 * The one request sent at the end (POST /v1/workspace/onboarding). Only the
 * questions this audience was asked go in, so an answer left over from a
 * changed mind is not sent.
 */
export function toRequest(state: FlowState): OnboardingRequest | null {
  if (state.audience === null || !complete(state)) return null;
  const keys = new Set(stepsFor(state.audience).flatMap((s) => s.questions.map((q) => q.key)));
  keys.delete("audience");
  const answers: Record<string, string | string[] | boolean> = {};
  for (const key of keys) {
    const v = state.answers[key];
    if (v === undefined || v === "") continue;
    answers[key] = typeof v === "string" ? v.trim() : isList(v) ? v.map((s) => s.trim()) : v;
  }
  const parsed = v1.onboardingRequest.safeParse({ audience: state.audience, answers });
  return parsed.success ? parsed.data : null;
}

// --- Kept in the browser between visits -------------------------------------

export const STORAGE_KEY = "ase.onboarding.v1";

/** Reads what was saved, or starts fresh when it is missing, old or broken. */
export function restore(saved: string | null): FlowState {
  if (saved === null) return EMPTY;
  try {
    const raw: unknown = JSON.parse(saved);
    if (typeof raw !== "object" || raw === null) return EMPTY;
    const r = raw as { audience?: unknown; answers?: unknown; at?: unknown };
    const aud = v1.audience.safeParse(r.audience);
    if (!aud.success) return EMPTY;
    const answers = v1.onboardingRequest.shape.answers.safeParse(r.answers);
    if (!answers.success) return EMPTY;
    const at = typeof r.at === "number" && Number.isInteger(r.at) ? r.at : 0;
    const max = stepsFor(aud.data).length - 1;
    return {
      audience: aud.data,
      answers: { ...answers.data, audience: aud.data },
      at: Math.min(Math.max(at, 0), max),
    };
  } catch {
    return EMPTY;
  }
}

export function save(state: FlowState): string {
  return JSON.stringify(state);
}
