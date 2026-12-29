/**
 * The limits an owner types during setup (screens 44 and 45), as rules.
 *
 * Setup used to keep these answers and enforce nothing. Now finishing setup
 * writes them for the workspace's agent, in the same transaction, so what
 * the owner read back is what the agent is held to:
 *
 *   perPaymentCap          the most for one payment
 *   dailyCap / weeklyCap   the period budget
 *   powerMode              "ask_every_time" sends every payment to a person
 *   approveAbove           above it, a person decides
 *   quietHours             outside the rule set's time window: nothing is paid
 *   twoPeopleAbove         the approval ladder's single-approver maximum
 *
 * The naira rules cover every payee the workspace has saved, because none
 * exist yet at setup. Only a person can save one, and the first payment to
 * each still needs a person (ADR 0016, rule 13).
 */
import {
  MandateId,
  Money,
  createMandate,
  instant,
  reviseMandate,
  timeWindow,
  type Instant,
  type TimeWindow,
} from "@ase/domain";
import type { Member } from "../member/ports";
import type { Audience, OnboardingAnswer, WorkspaceTransaction } from "./ports";

type Answers = Readonly<Record<string, OnboardingAnswer>>;

export interface SetupLimits {
  readonly period: "day" | "week";
  readonly budget: Money;
  readonly singleCap: Money;
  readonly threshold: Money;
  /** When payments may happen; null for any time. */
  readonly window: TimeWindow | null;
  readonly askEveryTime: boolean;
  /** Null keeps the workspace's ladder as it is. */
  readonly twoPeopleAbove: Money | null;
  readonly purpose: string;
}

export type ReadLimits =
  | { readonly kind: "limits"; readonly limits: SetupLimits }
  /** The answers carry no caps, so there is no rule to write. */
  | { readonly kind: "none" }
  | { readonly kind: "invalid"; readonly field: string; readonly reason: string };

/** Sandbox agents' own default (ADR 0014). An owner changes it on the rules page. */
const REQUESTS_PER_HOUR = 30;
const KOBO = /^[1-9]\d{0,17}$/;
const EVERY_DAY = [1, 2, 3, 4, 5, 6, 7] as const;

/** "22:00 to 07:00" to minutes of the day, or null when it doesn't read as two times. */
export function parseQuietHours(
  text: string,
): { readonly from: number; readonly to: number } | null {
  const m = /^([01]?\d|2[0-3]):([0-5]\d)\s*(?:to|-|\u2013)\s*([01]?\d|2[0-3]):([0-5]\d)$/i.exec(
    text.trim(),
  );
  if (m === null) return null;
  const from = Number(m[1]) * 60 + Number(m[2]);
  const to = Number(m[3]) * 60 + Number(m[4]);
  return from === to ? null : { from, to };
}

class Bad extends Error {
  constructor(
    readonly field: string,
    readonly reason: string,
  ) {
    super(reason);
  }
}

function naira(answers: Answers, field: string): Money | null {
  const v = answers[field];
  if (v === undefined || v === "") return null;
  if (typeof v !== "string" || !KOBO.test(v)) throw new Bad(field, "must be an amount in kobo");
  return Money.of(BigInt(v), "NGN");
}

function openHours(answers: Answers): TimeWindow | null {
  const v = answers["quietHours"];
  if (v === undefined || v === "") return null;
  const quiet = typeof v === "string" ? parseQuietHours(v) : null;
  if (quiet === null) throw new Bad("quietHours", 'must be two times, such as "22:00 to 07:00"');
  // Open from the end of the quiet hours until they start again. A window
  // ends at 1440 for midnight, never at 0.
  return timeWindow({
    days: EVERY_DAY,
    startMinute: quiet.to,
    endMinute: quiet.from === 0 ? 24 * 60 : quiet.from,
  });
}

/** What the agent is for. The purpose check reads it, so it names the categories picked. */
function purposeOf(answers: Answers): string {
  const picked = answers["categories"];
  const words = Array.isArray(picked)
    ? (picked as readonly string[])
        .map((c) => c.replaceAll("_", " ").trim())
        .filter((c) => c !== "")
    : [];
  const what = words.length === 0 ? "the bills its owner set up" : words.join(", ");
  return `Pay for ${what}`.slice(0, 500);
}

export function readSetupLimits(audience: Audience, answers: Answers): ReadLimits {
  const period = audience === "household" ? "week" : "day";
  const capKey = audience === "household" ? "weeklyCap" : "dailyCap";
  try {
    const singleCap = naira(answers, "perPaymentCap");
    const budget = naira(answers, capKey);
    if (singleCap === null && budget === null) return { kind: "none" };
    if (singleCap === null) throw new Bad("perPaymentCap", "is missing");
    if (budget === null) throw new Bad(capKey, "is missing");
    if (singleCap.greaterThan(budget)) {
      throw new Bad("perPaymentCap", `cannot be more than the ${period}'s cap`);
    }
    const askEveryTime = answers["powerMode"] === "ask_every_time";
    const above = naira(answers, "approveAbove");
    return {
      kind: "limits",
      limits: {
        period,
        budget,
        singleCap,
        threshold: askEveryTime
          ? Money.zero("NGN")
          : above === null || above.greaterThan(singleCap)
            ? singleCap
            : above,
        window: openHours(answers),
        askEveryTime,
        twoPeopleAbove: audience === "business" ? naira(answers, "twoPeopleAbove") : null,
        purpose: purposeOf(answers),
      },
    };
  } catch (error) {
    if (error instanceof Bad) return { kind: "invalid", field: error.field, reason: error.reason };
    throw error;
  }
}

/**
 * Writes the limits. False when the workspace has no agent yet, so there is
 * nobody to hold to them.
 *
 * The agent's dollar rules keep their own amounts, which setup doesn't ask
 * about, but "ask me every time" and the quiet hours are promises about
 * every payment, so they apply there too.
 */
export async function applySetupLimits(
  tx: WorkspaceTransaction,
  owner: Member,
  limits: SetupLimits,
  now: Instant,
): Promise<boolean> {
  const { rules } = tx;
  if (limits.twoPeopleAbove !== null) {
    const ladder = await rules.ladder();
    await rules.addLadder(
      ladder.version + 1,
      {
        singleApproverMax: limits.twoPeopleAbove,
        timezone: ladder.timezone,
        bankChangeHoldHours: ladder.bankChangeHoldHours,
      },
      owner.userId,
    );
  }
  const agentId = await tx.setupAgent();
  if (agentId === null) return false;

  const newest = (await rules.mandates())
    .filter((set) => set.agentId === agentId)
    .flatMap((set) => (set.versions[0] === undefined ? [] : [set.versions[0]]));
  const pending = MandateId("pending"); // the database gives the real id
  let version = (await rules.newestOverall(agentId))?.version ?? 0;

  const naira = newest.find((r) => r.mandate.currency === "NGN");
  const amounts = {
    purpose: limits.purpose,
    period: limits.period,
    periodBudget: limits.budget,
    singlePaymentCap: limits.singleCap,
    approvalThreshold: limits.threshold,
    timeWindow: limits.window,
  };
  version += 1;
  await rules.addMandate(
    naira === undefined
      ? createMandate({
          ...amounts,
          id: pending,
          workspaceId: owner.workspaceId,
          agentId,
          version,
          currency: "NGN",
          payees: {
            transfer: { payeeIds: [], tags: [], everySaved: true },
            bill: { payeeIds: [], tags: [], everySaved: true },
          },
          maxRequestsPerHour: REQUESTS_PER_HOUR,
          activeFrom: now,
          revokedAt: null,
        })
      : reviseMandate(naira.mandate, amounts, pending, startOf(naira.mandate, now), version),
    true,
  );

  const dollars = newest.find((r) => r.mandate.currency === "USD");
  if (
    dollars !== undefined &&
    dollars.mandate.revokedAt === null &&
    (limits.askEveryTime || limits.window !== null)
  ) {
    version += 1;
    await rules.addMandate(
      reviseMandate(
        dollars.mandate,
        {
          timeWindow: limits.window,
          ...(limits.askEveryTime ? { approvalThreshold: Money.zero("USD") } : {}),
        },
        pending,
        startOf(dollars.mandate, now),
        version,
      ),
      dollars.allowNight,
    );
  }
  return true;
}

/** A version scheduled to start later stays the floor (migrations 0007 and 0039). */
const startOf = (m: { readonly activeFrom: Instant }, now: Instant): Instant =>
  instant(Math.max(now, m.activeFrom));
