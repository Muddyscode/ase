import type { Answers, Audience, StepId } from "./flow";

/**
 * The words around the questions on screens 39 to 45: the line under each
 * title, the short descriptions on the big choices, and the rule read back
 * in plain words as the person sets it. Pure, so it is tested on its own.
 */

export const STEP_LABEL: Record<StepId, string> = {
  who: "Who",
  about: "About",
  payFor: "Pays for",
  power: "Power",
  approves: "Approvers",
};

export function lede(step: StepId, audience: Audience | null): string {
  switch (step) {
    case "who":
      return "Àṣẹ shapes itself around the answer. You can change everything later.";
    case "about":
      return audience === "household"
        ? "Tell it what to take off your hands."
        : "A few facts so Àṣẹ starts with the right categories and limits.";
    case "payFor":
      return "We picked these from your answers. Add the first people or companies you pay.";
    case "power":
      return "You decide how far it goes. It never pays above these numbers.";
    case "approves":
      return audience === "household"
        ? "Someone you trust can approve the bigger payments with you."
        : "These people get an invite and decide on payments above your line.";
  }
}

export const AUDIENCES: readonly {
  readonly value: Audience;
  readonly label: string;
  readonly line: string;
}[] = [
  {
    value: "founder",
    label: "A founder",
    line: "Runway, dollar bills and approvals in one place.",
  },
  {
    value: "business",
    label: "A business",
    line: "Suppliers, staff advances and approvals by amount.",
  },
  {
    value: "household",
    label: "Me and my household",
    line: "Rent, school fees and family, paid on time.",
  },
];

export const POWER_LINES: Record<string, string> = {
  ask_every_time: "Àṣẹ prepares every payment and waits for your yes.",
  within_limits:
    "It pays on its own inside your caps. The first payment to anyone new still waits for you.",
  routine_bills: "It pays people it has paid before and asks about anyone new.",
};

/** Kobo as a string ("60000000") to "₦600,000". Null when it is not an amount. */
export function naira(kobo: unknown): string | null {
  if (typeof kobo !== "string" || !/^[1-9]\d{0,11}00$/.test(kobo)) return null;
  return `₦${BigInt(kobo.slice(0, -2)).toLocaleString("en-NG")}`;
}

/** The rule as set so far, in one plain sentence, or null before there is one. */
export function ruleSentence(audience: Audience, answers: Answers): string | null {
  const mode = answers["powerMode"];
  if (typeof mode !== "string") return null;
  const one = naira(answers["perPaymentCap"]);
  const cap = naira(answers[audience === "household" ? "weeklyCap" : "dailyCap"]);
  const span = audience === "household" ? "a week" : "a day";
  if (mode === "ask_every_time") return "Àṣẹ asks you before every payment.";
  const limits =
    one !== null && cap !== null
      ? ` up to ${one} a payment and ${cap} ${span}`
      : one !== null
        ? ` up to ${one} a payment`
        : " within your caps";
  if (mode === "within_limits") return `Àṣẹ pays${limits}, and never above that.`;
  return `Àṣẹ pays bills it knows${limits}, and asks about anything new.`;
}
