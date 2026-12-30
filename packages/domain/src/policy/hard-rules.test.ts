import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { AgentId } from "../mandate/ids";
import { revokeMandate, type Mandate } from "../mandate/mandate";
import { MAX_MINOR, Money } from "../money/money";
import {
  AGENT,
  lagos,
  mandate,
  meter,
  ngn,
  ngnMandate,
  NOON_WEDNESDAY,
  rider,
  usd,
} from "../test-support/fixtures";
import { WorkspaceId } from "../ledger/ids";
import { PayeeId, type Payee } from "../payee/payee";
import { instant, type Instant } from "../time/instant";
import { timeWindow } from "../time/period";
import {
  evaluateHardRules,
  limitsStopping,
  HARD_RULES,
  InvalidPolicyInputError,
  InvalidSpendRequestError,
  type CheckCode,
  type HardRule,
  type HardRuleInput,
} from "./hard-rules";
import { atLeastAsStrict, OUTCOMES, strictest, type Outcome } from "./outcome";

/**
 * The baseline: a $20 Vercel payment, Wednesday noon, nothing spent yet,
 * under the fixture mandate ($500/month, $100 cap, review above $50,
 * Vercel and OpenAI only, 10 an hour, weekdays 08:00 to 20:00).
 * It passes every rule.
 */
interface Overrides {
  amount?: Money;
  merchant?: string;
  requestAgent?: string;
  agentStatus?: "active" | "paused";
  mandate?: Mandate | null;
  spent?: Money;
  requests?: number;
  now?: number;
}

function input(o: Overrides = {}): HardRuleInput {
  return {
    request: {
      agentId: AgentId(o.requestAgent ?? AGENT),
      amount: o.amount ?? usd(2_000n),
      rail: "card",
      merchant: o.merchant ?? "vercel.com",
    },
    agent: { id: AGENT, status: o.agentStatus ?? "active" },
    mandate: o.mandate === undefined ? mandate() : o.mandate,
    payee: null,
    usage: { periodSpent: o.spent ?? usd(0n), requestsInLastHour: o.requests ?? 0 },
    now: instant(o.now ?? NOON_WEDNESDAY),
  };
}

const check = (o: Overrides, rule: HardRule) => {
  const found = evaluateHardRules(input(o)).checks.find((c) => c.rule === rule);
  if (found === undefined) throw new Error(`no ${rule} check`);
  return found;
};

type Row = [
  name: string,
  overrides: Overrides,
  outcome: "pass" | "review" | "block",
  code: CheckCode | null,
];

/** One table per rule: pass, exact boundary, and every failure code. */
const TABLES: Record<HardRule, Row[]> = {
  agent_active: [
    ["active agent passes", {}, "pass", null],
    ["paused agent is blocked", { agentStatus: "paused" }, "block", "agent_paused"],
    [
      "request from another agent is blocked",
      { requestAgent: "agent_2" },
      "block",
      "agent_mismatch",
    ],
  ],
  mandate_active: [
    ["active mandate passes", {}, "pass", null],
    ["no mandate is blocked", { mandate: null }, "block", "mandate_inactive"],
    [
      "mandate not yet active",
      { mandate: mandate({ activeFrom: lagos(2026, 12, 3) }) },
      "block",
      "mandate_inactive",
    ],
    [
      "mandate active from exactly now",
      { mandate: mandate({ activeFrom: NOON_WEDNESDAY }) },
      "pass",
      null,
    ],
    [
      "revoked mandate",
      { mandate: revokeMandate(mandate(), lagos(2026, 12, 1)) },
      "block",
      "mandate_inactive",
    ],
    [
      "revoked exactly now",
      { mandate: revokeMandate(mandate(), NOON_WEDNESDAY) },
      "block",
      "mandate_inactive",
    ],
    [
      "another agent's mandate",
      { mandate: mandate({ agentId: AgentId("agent_2") }) },
      "block",
      "mandate_inactive",
    ],
  ],
  single_payment_cap: [
    ["well under the cap", {}, "pass", null],
    ["exactly the cap passes", { amount: usd(10_000n) }, "pass", null],
    ["one cent over the cap", { amount: usd(10_001n) }, "block", "over_single_cap"],
    [
      "request in naira against a dollar mandate",
      { amount: ngn(2_000n) },
      "block",
      "currency_not_in_mandate",
    ],
  ],
  period_budget: [
    ["nothing spent yet", {}, "pass", null],
    ["lands exactly on the budget", { spent: usd(48_000n) }, "pass", null],
    ["one cent over the budget", { spent: usd(48_001n) }, "block", "over_period_budget"],
    ["budget already used up", { spent: usd(50_000n) }, "block", "over_period_budget"],
    ["request in naira", { amount: ngn(2_000n) }, "block", "currency_not_in_mandate"],
  ],
  payee_allowed: [
    ["listed merchant", {}, "pass", null],
    ["listed merchant, different case and www", { merchant: " WWW.OpenAI.com " }, "pass", null],
    ["unlisted merchant", { merchant: "aws.amazon.com" }, "block", "merchant_not_allowed"],
    [
      "subdomain of a listed merchant",
      { merchant: "api.vercel.com" },
      "block",
      "merchant_not_allowed",
    ],
    [
      "look-alike merchant",
      { merchant: "vercel.com.evil.example" },
      "block",
      "merchant_not_allowed",
    ],
    ["empty merchant", { merchant: "" }, "block", "merchant_not_allowed"],
    [
      "deny list, other merchant",
      { mandate: mandate({ payees: { card: { mode: "deny", merchants: ["casino.example"] } } }) },
      "pass",
      null,
    ],
    [
      "deny list, denied merchant",
      {
        merchant: "casino.example",
        mandate: mandate({ payees: { card: { mode: "deny", merchants: ["casino.example"] } } }),
      },
      "block",
      "merchant_not_allowed",
    ],
    [
      "deny list bypass with a port",
      {
        merchant: "casino.example:443",
        mandate: mandate({ payees: { card: { mode: "deny", merchants: ["casino.example"] } } }),
      },
      "block",
      "merchant_not_allowed",
    ],
    [
      "deny list bypass with a path",
      {
        merchant: "casino.example/x",
        mandate: mandate({ payees: { card: { mode: "deny", merchants: ["casino.example"] } } }),
      },
      "block",
      "merchant_not_allowed",
    ],
    [
      "deny list bypass with a Cyrillic letter",
      {
        merchant: "cas\u0456no.example",
        mandate: mandate({ payees: { card: { mode: "deny", merchants: ["casino.example"] } } }),
      },
      "block",
      "merchant_not_allowed",
    ],
    [
      "allow list entry with a trailing space and capitals",
      { merchant: "Vercel.com " },
      "pass",
      null,
    ],
  ],
  velocity: [
    ["no recent requests", {}, "pass", null],
    ["one under the limit", { requests: 9 }, "pass", null],
    ["at the limit", { requests: 10 }, "block", "velocity_exceeded"],
    ["far over the limit", { requests: 500 }, "block", "velocity_exceeded"],
  ],
  time_window: [
    ["Wednesday noon", {}, "pass", null],
    ["08:00 exactly", { now: lagos(2026, 12, 2, 8, 0) }, "pass", null],
    ["07:59", { now: lagos(2026, 12, 2, 7, 59) }, "block", "outside_time_window"],
    ["20:00 exactly", { now: lagos(2026, 12, 2, 20, 0) }, "block", "outside_time_window"],
    ["Saturday noon", { now: lagos(2026, 12, 5, 12) }, "block", "outside_time_window"],
    [
      "no window set, Sunday 03:00",
      { mandate: mandate({ timeWindow: null }), now: lagos(2026, 12, 6, 3) },
      "pass",
      null,
    ],
    [
      "overnight window, Friday 23:30",
      {
        mandate: mandate({
          timeWindow: timeWindow({ days: [5], startMinute: 1320, endMinute: 360 }),
        }),
        now: lagos(2026, 12, 4, 23, 30),
      },
      "pass",
      null,
    ],
  ],
  approval_threshold: [
    ["under the threshold", {}, "pass", null],
    ["exactly the threshold", { amount: usd(5_000n) }, "pass", null],
    ["one cent over goes to review", { amount: usd(5_001n) }, "review", "over_approval_threshold"],
    [
      "zero threshold reviews everything",
      { amount: usd(1n), mandate: mandate({ approvalThreshold: usd(0n) }) },
      "review",
      "over_approval_threshold",
    ],
    ["request in naira", { amount: ngn(2_000n) }, "block", "currency_not_in_mandate"],
  ],
};

describe.each(HARD_RULES.map((rule) => [rule]))("%s", (rule) => {
  it.each(TABLES[rule])("%s", (_name, overrides, outcome, code) => {
    const result = check(overrides, rule);
    expect(result.outcome).toBe(outcome);
    expect(result.code).toBe(code);
  });
});

describe("evaluateHardRules", () => {
  it("approves the baseline, with all eight checks passing in order", () => {
    const decision = evaluateHardRules(input());
    expect(decision.outcome).toBe("approve");
    expect(decision.checks.map((c) => c.rule)).toEqual(HARD_RULES);
    expect(decision.checks.every((c) => c.outcome === "pass")).toBe(true);
  });

  it("runs every check, reporting all failures in one decision (ADR 0003, A2)", () => {
    const decision = evaluateHardRules(
      input({ amount: usd(20_000n), merchant: "aws.amazon.com", requests: 10 }),
    );
    expect(decision.outcome).toBe("block");
    expect(decision.checks.filter((c) => c.outcome !== "pass").map((c) => c.code)).toEqual([
      "over_single_cap",
      "merchant_not_allowed",
      "velocity_exceeded",
      "over_approval_threshold",
    ]);
  });

  it("an absurd amount is blocked, not an out-of-range crash (Unit 3 review)", () => {
    const d = evaluateHardRules(input({ amount: usd(MAX_MINOR), spent: usd(1n) }));
    expect(d.outcome).toBe("block");
    expect(check({ amount: usd(MAX_MINOR), spent: usd(1n) }, "period_budget").code).toBe(
      "over_period_budget",
    );
  });

  it("records at most 253 characters of the agent's merchant string", () => {
    const c = check({ merchant: "x".repeat(100_000) }, "payee_allowed");
    expect(c.code).toBe("merchant_not_allowed");
    expect(String(c.details.merchant).length).toBe(253);
  });

  it("over the threshold alone gives review, not block", () => {
    expect(evaluateHardRules(input({ amount: usd(7_500n) })).outcome).toBe("review");
  });

  it("block beats review", () => {
    expect(
      evaluateHardRules(input({ amount: usd(7_500n), merchant: "aws.amazon.com" })).outcome,
    ).toBe("block");
  });

  it("without a usable mandate, rules 3 to 8 block as mandate_inactive", () => {
    const decision = evaluateHardRules(input({ mandate: null }));
    expect(decision.checks.slice(1).every((c) => c.code === "mandate_inactive")).toBe(true);
    expect(decision.checks).toHaveLength(8);
  });

  it("explains in plain words, with money as decimal strings", () => {
    const budget = check({ spent: usd(48_001n) }, "period_budget");
    expect(budget.message).toBe("This would exceed the monthly budget.");
    expect(budget.details).toEqual({
      period: "month",
      spent: "480.01 USD",
      amount: "20.00 USD",
      budget: "500.00 USD",
    });
  });

  it("freezes the decision and every check", () => {
    const decision = evaluateHardRules(input());
    expect(Object.isFrozen(decision) && Object.isFrozen(decision.checks)).toBe(true);
    expect(decision.checks.every((c) => Object.isFrozen(c) && Object.isFrozen(c.details))).toBe(
      true,
    );
  });

  it.each([
    ["zero amount", { amount: usd(0n) }],
    ["negative amount", { amount: usd(-100n) }],
  ])("refuses a %s with invalid_amount before any rule runs", (_name, o) => {
    expect(() => evaluateHardRules(input(o))).toThrow(InvalidSpendRequestError);
  });

  it.each([
    [
      "negative request count",
      { ...input(), usage: { periodSpent: usd(0n), requestsInLastHour: -1 } },
    ],
    [
      "fractional request count",
      { ...input(), usage: { periodSpent: usd(0n), requestsInLastHour: 1.5 } },
    ],
    [
      "negative period spend",
      { ...input(), usage: { periodSpent: usd(-1n), requestsInLastHour: 0 } },
    ],
    [
      "period spend in another currency",
      { ...input(), usage: { periodSpent: ngn(0n), requestsInLastHour: 0 } },
    ],
    ["fractional now", { ...input(), now: 1.5 as Instant }],
  ])("refuses caller bugs: %s", (_name, bad) => {
    expect(() => evaluateHardRules(bad)).toThrow(InvalidPolicyInputError);
  });
});

describe("properties", () => {
  const outcome = fc.constantFrom<Outcome>(...OUTCOMES);

  it("strictest is commutative, associative and never looser than any input", () => {
    fc.assert(
      fc.property(fc.array(outcome, { maxLength: 8 }), outcome, outcome, (list, a, b) => {
        expect(strictest(a, b)).toBe(strictest(b, a));
        expect(strictest(strictest(a, b), ...list)).toBe(strictest(a, strictest(b, ...list)));
        const s = strictest(...list);
        expect(list.every((o) => atLeastAsStrict(s, o))).toBe(true);
      }),
    );
  });

  // Random but valid inputs around the fixture mandate.
  const scenario = fc.record({
    amount: fc.bigInt({ min: 1n, max: 60_000n }),
    spent: fc.bigInt({ min: 0n, max: 60_000n }),
    requests: fc.integer({ min: 0, max: 20 }),
    merchant: fc.constantFrom("vercel.com", "openai.com", "aws.amazon.com"),
    paused: fc.boolean(),
    hour: fc.integer({ min: 0, max: 23 }),
    day: fc.integer({ min: 30, max: 36 }), // Monday 30 Nov to Sunday 6 Dec 2026
  });
  type Scenario = typeof scenario extends fc.Arbitrary<infer T> ? T : never;
  const toInput = (s: Scenario) =>
    input({
      amount: usd(s.amount),
      spent: usd(s.spent),
      requests: s.requests,
      merchant: s.merchant,
      agentStatus: s.paused ? "paused" : "active",
      now: lagos(2026, 11, s.day, s.hour),
    });

  it("the outcome is always the strictest of the eight checks, which are always all present", () => {
    fc.assert(
      fc.property(scenario, (s) => {
        const d = evaluateHardRules(toInput(s));
        expect(d.checks.map((c) => c.rule)).toEqual(HARD_RULES);
        expect(d.outcome).toBe(
          strictest(...d.checks.map((c) => (c.outcome === "pass" ? "approve" : c.outcome))),
        );
      }),
    );
  });

  it("raising the amount never makes the outcome less strict", () => {
    fc.assert(
      fc.property(scenario, fc.bigInt({ min: 1n, max: 60_000n }), (s, extra) => {
        const before = evaluateHardRules(toInput(s)).outcome;
        const after = evaluateHardRules(toInput({ ...s, amount: s.amount + extra })).outcome;
        expect(atLeastAsStrict(after, before)).toBe(true);
      }),
    );
  });

  it("more spend or more recent requests never make the outcome less strict", () => {
    fc.assert(
      fc.property(
        scenario,
        fc.bigInt({ min: 0n, max: 60_000n }),
        fc.integer({ min: 0, max: 20 }),
        (s, extraSpent, extraRequests) => {
          const before = evaluateHardRules(toInput(s)).outcome;
          const after = evaluateHardRules(
            toInput({ ...s, spent: s.spent + extraSpent, requests: s.requests + extraRequests }),
          ).outcome;
          expect(atLeastAsStrict(after, before)).toBe(true);
        },
      ),
    );
  });
});

/**
 * Transfers and bills (ADR 0004): the naira fixture mandate, a ₦3,500 payout
 * to rider Emeka (tagged "riders"), Wednesday noon. It passes every rule.
 */
interface SavedOverrides {
  rail?: "transfer" | "bill";
  amount?: Money;
  payeeId?: string;
  payee?: Payee | null;
  mandate?: Mandate;
  now?: number;
}

function savedInput(o: SavedOverrides = {}): HardRuleInput {
  const payee = o.payee === undefined ? rider() : o.payee;
  const m = o.mandate ?? ngnMandate();
  return {
    request: {
      agentId: AGENT,
      amount: o.amount ?? ngn(350_000n),
      rail: o.rail ?? "transfer",
      payeeId: PayeeId(o.payeeId ?? payee?.id ?? "payee_missing"),
    },
    agent: { id: AGENT, status: "active" },
    mandate: m,
    payee,
    usage: { periodSpent: Money.of(0n, m.currency), requestsInLastHour: 0 },
    now: instant(o.now ?? NOON_WEDNESDAY),
  };
}

const savedCheck = (o: SavedOverrides, rule: HardRule = "payee_allowed") => {
  const found = evaluateHardRules(savedInput(o)).checks.find((c) => c.rule === rule);
  if (found === undefined) throw new Error(`no ${rule} check`);
  return found;
};

type SavedRow = [string, SavedOverrides, "pass" | "block", CheckCode | null];

describe("payee_allowed, transfers and bills", () => {
  const rows: SavedRow[] = [
    ["rider allowed by tag", {}, "pass", null],
    [
      "supplier allowed by id",
      { payee: rider({ id: PayeeId("payee_supplier"), tags: [] }) },
      "pass",
      null,
    ],
    ["meter bill allowed by id", { rail: "bill", payee: meter() }, "pass", null],
    [
      "payee that does not exist",
      { payee: null, payeeId: "payee_ghost" },
      "block",
      "payee_not_allowed",
    ],
    [
      "payee not in the rule",
      { payee: rider({ id: PayeeId("payee_x"), tags: ["lekki"] }) },
      "block",
      "payee_not_allowed",
    ],
    ["disabled payee", { payee: rider({ status: "disabled" }) }, "block", "payee_not_allowed"],
    [
      "another workspace's payee",
      { payee: rider({ workspaceId: WorkspaceId("ws_2") }) },
      "block",
      "payee_not_allowed",
    ],
    [
      "bank account sent as a bill",
      { rail: "bill", payee: rider({ id: PayeeId("payee_meter") }) },
      "block",
      "payee_not_allowed",
    ],
    [
      "biller sent as a transfer",
      { payee: meter({ tags: ["riders"] }) },
      "block",
      "payee_not_allowed",
    ],
    [
      "added an hour ago, still cooling off",
      { payee: rider({ createdAt: lagos(2026, 12, 2, 11), activeFrom: lagos(2026, 12, 3, 11) }) },
      "block",
      "payee_cooling_off",
    ],
    [
      "cooling-off ends exactly now",
      { payee: rider({ createdAt: lagos(2026, 12, 1, 12), activeFrom: NOON_WEDNESDAY }) },
      "pass",
      null,
    ],
    [
      "status still says cooling_off, but activeFrom has passed",
      { payee: rider({ status: "cooling_off" }) },
      "pass",
      null,
    ],
    [
      "transfer under a mandate with no transfer rule",
      {
        mandate: ngnMandate({ payees: { bill: { payeeIds: [PayeeId("payee_meter")], tags: [] } } }),
      },
      "block",
      "rail_not_in_mandate",
    ],
    [
      "transfer under a dollar card mandate",
      { mandate: mandate() },
      "block",
      "rail_not_in_mandate",
    ],
  ];
  it.each(rows)("%s", (_name, o, outcome, code) => {
    const c = savedCheck(o);
    expect(c.outcome).toBe(outcome);
    expect(c.code).toBe(code);
  });

  it("a card payment under a naira mandate is blocked as rail_not_in_mandate", () => {
    const c = check(
      { mandate: ngnMandate(), amount: usd(2_000n), spent: ngn(0n) },
      "payee_allowed",
    );
    expect(c.code).toBe("rail_not_in_mandate");
  });

  it("a dollar transfer is blocked by rule 3 as currency_not_in_mandate", () => {
    const c = savedCheck({ amount: usd(2_000n) }, "single_payment_cap");
    expect(c.code).toBe("currency_not_in_mandate");
    expect(c.details).toMatchObject({ rail: "transfer" });
  });

  it("a naira card payment is blocked by rule 3, whatever the mandate", () => {
    expect(check({ amount: ngn(2_000n) }, "single_payment_cap").code).toBe(
      "currency_not_in_mandate",
    );
  });

  it("approves the baseline payout, with all eight checks in order", () => {
    const d = evaluateHardRules(savedInput());
    expect(d.outcome).toBe("approve");
    expect(d.checks.map((c) => c.rule)).toEqual(HARD_RULES);
  });

  it("over ₦4,000 to a rider goes to review", () => {
    expect(evaluateHardRules(savedInput({ amount: ngn(450_000n) })).outcome).toBe("review");
  });

  it("records the payee label when allowed, and at most 64 characters of the agent's id", () => {
    expect(savedCheck({}).details).toMatchObject({ label: "Rider: Emeka O." });
    const c = savedCheck({ payee: null, payeeId: "p".repeat(10_000) });
    expect(String(c.details.payeeId).length).toBe(64);
  });

  it.each([
    ["a payee passed in for a card payment", { ...input(), payee: rider() }],
    ["a payee other than the one requested", savedInput({ payeeId: "payee_other" })],
  ])("refuses caller bugs: %s", (_name, bad) => {
    expect(() => evaluateHardRules(bad)).toThrow(InvalidPolicyInputError);
  });

  it.each([
    ["no rail", { ...savedInput(), request: { agentId: AGENT, amount: ngn(1n) } }],
    [
      "blank payee id",
      { ...savedInput(), payee: null, request: { ...savedInput().request, payeeId: " " } },
    ],
  ])("refuses an unusable request: %s", (_name, bad) => {
    expect(() => evaluateHardRules(bad as HardRuleInput)).toThrow(InvalidSpendRequestError);
  });
});

describe("a standing approval (repeating payments, rule 3)", () => {
  const over = { ...input({ amount: usd(7_500n) }) };
  const threshold = (i: HardRuleInput) =>
    evaluateHardRules(i).checks.find((c) => c.rule === "approval_threshold");

  it("passes the threshold up to the amount a person approved", () => {
    const c = threshold({ ...over, standingApproval: usd(7_500n) });
    expect(c?.outcome).toBe("pass");
    expect(c?.details["standing_approval"]).toBe("75.00 USD");
    expect(evaluateHardRules({ ...over, standingApproval: usd(10_000n) }).outcome).toBe("approve");
  });

  it("one cent above the approved amount still goes to a person", () => {
    expect(threshold({ ...over, standingApproval: usd(7_499n) })?.code).toBe(
      "over_approval_threshold",
    );
  });

  it("above the approved amount goes to a person even below the threshold (rule 5)", () => {
    const small = input({ amount: usd(1_000n) });
    expect(evaluateHardRules(small).outcome).toBe("approve");
    const c = threshold({ ...small, standingApproval: usd(900n) });
    expect(c?.outcome).toBe("review");
    expect(c?.code).toBe("over_approved_amount");
  });

  it("an approval in another currency, or none, changes nothing", () => {
    expect(threshold({ ...over, standingApproval: ngn(1_000_000n) })?.outcome).toBe("review");
    expect(threshold({ ...over, standingApproval: null })?.outcome).toBe("review");
  });

  it("never lifts a block: the cap and the budget still apply", () => {
    const d = evaluateHardRules({
      ...input({ amount: usd(20_000n) }),
      standingApproval: usd(20_000n),
    });
    expect(d.outcome).toBe("block");
    expect(d.checks.find((c) => c.rule === "single_payment_cap")?.code).toBe("over_single_cap");
  });

  it("changes only the threshold, by the approved amount (property)", () => {
    fc.assert(
      fc.property(
        fc.bigInt({ min: 1n, max: 30_000n }),
        fc.bigInt({ min: 0n, max: 30_000n }),
        (a, s) => {
          const base = input({ amount: usd(a) });
          const with_ = evaluateHardRules({ ...base, standingApproval: usd(s) });
          const without = evaluateHardRules(base);
          // Only the threshold may differ, and it follows the approved amount.
          for (const [i, c] of with_.checks.entries()) {
            if (c.rule !== "approval_threshold") expect(c).toEqual(without.checks[i]);
          }
          const t = with_.checks.find((c) => c.rule === "approval_threshold");
          expect(t?.outcome).toBe(a > s ? "review" : "pass");
        },
      ),
    );
  });
});

describe("an owner's yes past a limit (repeating payments, unit 61)", () => {
  const over = {
    amount: usd(15_000n),
    spent: usd(490_00n),
    requests: 10,
    now: lagos(2026, 12, 5, 12),
  };
  const by = "owner-1";

  it("passes exactly the limits named, and says so", () => {
    const d = evaluateHardRules({
      ...input(over),
      ownerPass: { rules: ["single_payment_cap", "period_budget", "velocity", "time_window"], by },
    });
    const passed = d.checks.filter((c) => c.code === "passed_by_owner");
    expect(passed.map((c) => c.rule)).toEqual([
      "single_payment_cap",
      "period_budget",
      "velocity",
      "time_window",
    ]);
    expect(passed.every((c) => c.outcome === "pass" && c.details["passed_by"] === by)).toBe(true);
    expect(passed[0]?.details["passed"]).toBe("over_single_cap");
    expect(passed[0]?.message).toContain("An owner approved this one payment past it.");
    // Above the approval threshold still needs a person: the yes is to the limits only.
    expect(d.outcome).toBe("review");
  });

  it("leaves a limit it does not name, and never passes a payee or a paused agent", () => {
    const d = evaluateHardRules({
      ...input(over),
      ownerPass: { rules: ["single_payment_cap"], by },
    });
    expect(d.outcome).toBe("block");
    expect(d.checks.find((c) => c.rule === "period_budget")?.outcome).toBe("block");
    const merchant = evaluateHardRules({
      ...input({ merchant: "evil.example" }),
      ownerPass: { rules: ["single_payment_cap", "period_budget", "velocity", "time_window"], by },
    });
    expect(merchant.outcome).toBe("block");
    const paused = evaluateHardRules({
      ...input({ agentStatus: "paused" }),
      ownerPass: { rules: ["single_payment_cap"], by },
    });
    expect(paused.outcome).toBe("block");
  });

  it("does not pass the cap's currency check, only its amount", () => {
    const d = evaluateHardRules({
      ...input({ amount: ngn(100_000n) }),
      ownerPass: { rules: ["single_payment_cap", "period_budget"], by },
    });
    expect(d.outcome).toBe("block");
    expect(d.checks.some((c) => c.code === "passed_by_owner")).toBe(false);
  });

  it("splits what stops a payment into what an owner can pass and the rest", () => {
    expect(limitsStopping(evaluateHardRules(input(over)).checks)).toEqual({
      passable: ["single_payment_cap", "period_budget", "velocity", "time_window"],
      other: false,
    });
    expect(limitsStopping(evaluateHardRules(input({ merchant: "evil.example" })).checks)).toEqual({
      passable: [],
      other: true,
    });
  });
});

describe("a bill above its approved amount (unit 68, rule 3)", () => {
  const by = "owner-1";
  const above = { ...input({ amount: usd(1_000n) }), standingApproval: usd(900n) };

  it("stops as a limit an owner can allow for that one payment", () => {
    const d = evaluateHardRules(above);
    expect(d.outcome).toBe("review");
    expect(limitsStopping(d.checks)).toEqual({ passable: ["approval_threshold"], other: false });
    const allowed = evaluateHardRules({
      ...above,
      ownerPass: { rules: ["approval_threshold"], by },
    });
    expect(allowed.outcome).toBe("approve");
    expect(allowed.checks.find((c) => c.rule === "approval_threshold")).toMatchObject({
      outcome: "pass",
      code: "passed_by_owner",
      details: { passed: "over_approved_amount", passed_by: by },
    });
  });

  it("above the approval threshold, an owner's yes is not enough: someone else approves", () => {
    const d = evaluateHardRules({
      ...input({ amount: usd(7_500n) }),
      standingApproval: usd(900n),
      ownerPass: { rules: ["approval_threshold"], by },
    });
    expect(d.outcome).toBe("review");
    expect(d.checks.find((c) => c.rule === "approval_threshold")?.code).toBe(
      "over_approval_threshold",
    );
    expect(limitsStopping(d.checks).passable).toEqual([]);
  });
});

describe("a payee the owner confirmed at set-up (unit 68, rule 2)", () => {
  const inAnHour = instant(NOON_WEDNESDAY + 60 * 60_000);
  const payeeCheck = (i: HardRuleInput) =>
    evaluateHardRules(i).checks.find((c) => c.rule === "payee_allowed");

  it("does not wait out the cooling-off", () => {
    const fresh = { ...savedInput(), payee: rider({ activeFrom: inAnHour }) };
    expect(payeeCheck(fresh)?.code).toBe("payee_cooling_off");
    expect(payeeCheck({ ...fresh, payeeConfirmed: false })?.code).toBe("payee_cooling_off");
    expect(payeeCheck({ ...fresh, payeeConfirmed: true })).toMatchObject({
      outcome: "pass",
      code: null,
      details: { confirmed_at_setup: true },
    });
  });

  it("loosens nothing else about the payee", () => {
    for (const payee of [
      rider({ status: "disabled" }),
      rider({ tags: [], activeFrom: inAnHour }),
      null,
    ]) {
      const check = payeeCheck({ ...savedInput(), payee, payeeConfirmed: true });
      expect(check).toMatchObject({ outcome: "block", code: "payee_not_allowed" });
    }
  });
});
