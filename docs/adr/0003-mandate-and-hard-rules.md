# ADR 0003: Mandate and hard-rule policy (Unit 3)

- Status: Accepted (2026-12-03). Approved as proposed.
- Date: 2026-12-01
- Unit: 3 (mandate and hard-rule policy in `domain`)
- Deciders: Muddyscode (final say), Claude (proposal)

## 1. Context

A mandate is the authority an owner gives an agent: a purpose in words, a
budget per period, a cap per payment, merchant rules and an approval
threshold (blueprint section 3). The hard rules are the deterministic checks
that run on every spend request before anything slow or fuzzy (the LLM,
anomaly and FX checks). They are the floor of the whole safety story: the
LLM can only make a decision stricter, so if the hard rules are wrong,
nothing above them can fix it.

Blueprint references: section 3 (Mandate entity, Decision entity, business
rules 1 and 5, "the outcome is the strictest result of all checks"), section
5 (`mandates` and `decisions` tables, performance plan: hard rules on one
row-locked read, under 50 ms) and section 7 (Unit 3 is done when 30+
table-driven tests across all rules pass).

Like Unit 2, this unit is pure `domain`: no database, no clock, no I/O.

## 2. Decision

### 2.1 What gets built

```text
packages/domain/src/
  time/        Instant (epoch milliseconds), Lagos-time helpers, period windows
  mandate/     Mandate value object, validation, revise (new version)
  policy/      Outcome, strictest(), the eight checks, evaluateHardRules()
```

### 2.2 Mandate

```ts
interface Mandate {
  id: MandateId;
  workspaceId: WorkspaceId;
  agentId: AgentId;
  version: number; // 1, 2, 3 ... ; edits create a new version
  purpose: string; // 1 to 500 characters, trimmed
  currency: Currency; // one currency per mandate (see A1)
  period: "day" | "week" | "month";
  periodBudget: Money; // > 0
  singlePaymentCap: Money; // > 0 and <= periodBudget
  approvalThreshold: Money; // >= 0 and <= singlePaymentCap
  merchants: MerchantRule; // see 2.4
  maxRequestsPerHour: number; // whole number, 1 to 10,000
  timeWindow: TimeWindow | null; // null means any time
  activeFrom: Instant;
  revokedAt: Instant | null;
}
```

- Built only through `createMandate(input)`, which validates every field and
  throws a `DomainError` with a stable code (`invalid_mandate`, with the
  failing field in `details`). Returned objects are frozen.
- `reviseMandate(current, changes, newId, activeFrom)` returns version
  `current.version + 1` with the changes applied and validated. The old
  version is untouched. `revokeMandate(current, at)` returns a copy with
  `revokedAt` set.
- Every `Money` field must be in the mandate's `currency`.

### 2.3 What the policy is given

The policy never reads anything. The use case (Unit 5) gathers these inside
one transaction, under a row lock, and passes them in:

```ts
interface HardRuleInput {
  request: {
    // the parts of a spend intent the rules need
    agentId: AgentId;
    amount: Money;
    merchant: string;
  };
  agent: { id: AgentId; status: "active" | "paused" };
  mandate: Mandate | null; // the agent's latest version, or null if none
  usage: {
    periodSpent: Money; // held + settled spend in the current period
    requestsInLastHour: number; // this agent's intents in the past 60 min
  };
  now: Instant;
}
```

`periodWindow(period, now)` is exported so the use case can compute exactly
the window the policy assumes when it queries `periodSpent`.

### 2.4 The checks, in blueprint order

Each check returns `{ rule, outcome, code, message, details }`, where
`outcome` is `pass`, `review` or `block`. The codes are stable strings for
the API and the receipt.

| #   | Rule               | Fails when                                                                                  | Outcome | Code                                          |
| --- | ------------------ | ------------------------------------------------------------------------------------------- | ------- | --------------------------------------------- |
| 1   | Agent active       | `agent.status` is `paused`, or the request's agent is not this agent                        | block   | `agent_paused` / `agent_mismatch`             |
| 2   | Mandate active     | no mandate, `now < activeFrom`, `revokedAt <= now`, or the mandate belongs to another agent | block   | `mandate_inactive`                            |
| 3   | Single-payment cap | request currency differs from the mandate's, or `amount > singlePaymentCap`                 | block   | `currency_not_in_mandate` / `over_single_cap` |
| 4   | Period budget      | `periodSpent + amount > periodBudget`                                                       | block   | `over_period_budget`                          |
| 5   | Merchant allowed   | merchant fails the merchant rule                                                            | block   | `merchant_not_allowed`                        |
| 6   | Velocity           | `requestsInLastHour >= maxRequestsPerHour`                                                  | block   | `velocity_exceeded`                           |
| 7   | Time window        | `now` (Lagos time) is outside `timeWindow`                                                  | block   | `outside_time_window`                         |
| 8   | Approval threshold | `amount > approvalThreshold`                                                                | review  | `over_approval_threshold`                     |

- **Rule 8 is blueprint business rule 5, not one of its seven hard rules.**
  It is included here because it is deterministic, reads only the mandate,
  and its result must be known before the LLM runs. (See A5.)
- **`amount` must be positive.** A zero or negative request is refused before
  the rules run, with `invalid_amount`. Agents cannot request refunds.
- **Merchant rule:** either `{ mode: "allow", merchants: [...] }` (only these,
  at least one) or `{ mode: "deny", merchants: [...] }` (anything except
  these, possibly an empty list). Merchants are compared after normalising:
  trim, lowercase, strip a leading `www.` and a trailing `.`. Matching is
  exact on the normalised string. (See A6.)
- **Time window:** days of the week plus a start and end time of day in
  Lagos time, minute precision, for example Monday to Friday 08:00 to 20:00.
  Start is inclusive, end is exclusive. If end is before start the window
  wraps past midnight (22:00 to 06:00). Days refer to the day the window
  starts on.

### 2.5 Combining the checks

```ts
type Outcome = "approve" | "review" | "block";
function strictest(...outcomes: Outcome[]): Outcome; // block > review > approve

interface HardRuleDecision {
  outcome: Outcome; // strictest of all checks; approve if all pass
  checks: readonly CheckResult[]; // all eight, in order, every time
}
```

- **Every check runs, every time.** Rules are not short-circuited at the
  first block. They are pure and cost microseconds, and the Decision must
  record "every rule that fired and why" (blueprint section 3). An agent
  blocked for the budget also learns that the merchant was wrong, in one
  round trip.
- When rule 2 fails (no usable mandate), rules 3 to 8 have nothing to check
  against. They report `block` with code `mandate_inactive` instead of
  guessing, so the list always has eight entries.
- `strictest` is exported now because Unit 6 merges the LLM, anomaly and FX
  checks through it. Its law (it can only ever move toward block) is
  property-tested here, so Unit 6 inherits a proven function.

### 2.6 Time and periods

- `Instant` is a branded whole number of milliseconds since 1970 (UTC). The
  domain never calls `Date.now()`; `now` is always passed in.
- Periods are calendar periods in Lagos time, not rolling windows:
  - `day`: midnight to midnight;
  - `week`: Monday 00:00 to the next Monday 00:00;
  - `month`: the 1st 00:00 to the next 1st 00:00.
- Lagos is UTC+1 all year with no daylight saving, so the conversion is a
  fixed one-hour offset. No time-zone library is needed. (See A3.)
- Velocity is a rolling 60 minutes, not a calendar hour, so an agent cannot
  burst at 10:59 and again at 11:00.

### 2.7 Tests

- **Table-driven:** one table per rule, each with the pass case, the exact
  boundary (equal to the cap passes, one kobo over blocks), and every failure
  code. Target at least 40 rows, above the blueprint's 30.
- **Mandate validation:** one row per invalid field.
- **Periods and time windows:** boundaries at midnight Lagos time (23:00 UTC
  the day before), Monday starts, month ends including February in leap and
  non-leap years, and wrapping windows.
- **Properties (fast-check):**
  - the outcome always equals `strictest` of the eight check outcomes;
  - raising the amount never makes the outcome less strict (monotonicity);
  - raising `periodSpent` or `requestsInLastHour` never makes it less strict;
  - `strictest` is commutative and associative, and never returns something
    looser than any input;
  - every decision has exactly eight checks, in order.

## 3. Assumptions (every one, explicitly)

Decisions for you first; the rest follow from the blueprint.

- **A1. A mandate has one currency, and requests in another are blocked.**
  The blueprint's `mandates` table has `budget_minor` without a currency,
  and FX conversion only exists from Unit 7. So a mandate is in NGN or in
  USD, and a request in the other currency is blocked with
  `currency_not_in_mandate`. Expect most agent mandates to be in USD, since
  the cards are dollar cards. If you want one mandate to budget across both
  currencies, that needs FX in the hard rules, and this unit would have to
  wait for Unit 7.
- **A2. Every check runs; none short-circuit.** Explained in 2.5. The
  blueprint's "cheapest first" order is kept as the reporting order. It
  matters for reads, and the reads happen once, before the policy runs.
- **A3. Periods follow Lagos time (UTC+1), for every workspace, and weeks
  start on Monday.** All first users are Nigerian. A per-workspace time zone
  would need a time-zone library and a `workspaces` column; I suggest
  waiting until a non-Lagos customer exists.
- **A4. Velocity counts every request the agent submitted in the last 60
  minutes, including blocked ones.** Otherwise an agent stuck in a loop
  could hammer the API forever as long as each request is blocked. The
  request being evaluated is not counted, so a limit of 10 allows 10
  requests an hour.
- **A5. The approval threshold check lives in this unit.** See 2.4. A
  request above the threshold gets `review` from the hard rules; the LLM can
  then only keep it at review or make it a block.
- **A6. Merchant matching is exact after normalising.** `vercel.com` does not
  match `api.vercel.com`, and there are no wildcards. Suffix matching is
  easy to get subtly wrong (`evilvercel.com`), so I would add it only when a
  real merchant needs it.
- **A7. Equal to a limit passes.** `amount == singlePaymentCap` passes, and so
  does spend that lands exactly on the budget. `amount == approvalThreshold`
  is approved; only strictly above it goes to review.
- **A8. `periodSpent` is the caller's responsibility.** The policy trusts
  the number it is given. Unit 5 decides exactly what counts (holds plus
  settled, minus releases) and must compute it inside the same transaction,
  under a lock, or two parallel requests could each see room in the budget.
  Unit 5's ADR will cover that race explicitly.
- **A9. The wallet balance (`insufficient_funds`) is not a hard rule here.**
  It is a property of the workspace wallet, not the mandate, and ADR 0002 A6
  already places it in the Unit 5 use case that reads the balance under a
  row lock.
- **A10. A mandate's own fields are its limits.** `maxRequestsPerHour`,
  `timeWindow`, `currency` and `revokedAt` are not columns in the
  blueprint's `mandates` table today. Unit 4 must add them (or put them in a
  `limits jsonb` column). I will raise it in the Unit 4 ADR, not change the
  blueprint now.
- **A11. Velocity limit is required, between 1 and 10,000 per hour.** No
  "unlimited" option. A runaway agent is the exact failure this product
  exists to stop.
- **A12. Who may create or revise a mandate (owners only) is not checked
  here.** That is an authorisation rule about members, enforced by the use
  case and row-level security in Units 4 and 5.
- **A13. Time is epoch milliseconds, not `Date` or `Temporal`.** `Date`
  objects are mutable and `Temporal` is not available in Node 24 without a
  flag (I am fairly sure, not certain; it does not matter because nothing
  here needs it). Day, hour and weekday come from `Date`'s UTC getters on a
  copy, which keeps the float ban intact (no `Math.floor`).

## 4. Out of scope (later units)

- The intent check (LLM), anomaly checks and FX guard: Units 6 and 7.
- The Spend Intent aggregate and its lifecycle states: Unit 5.
- Persisting mandates and decisions: Unit 4.
- The wallet top-up counterpart account (ADR 0002, section 4) is still open
  and will be raised before the top-up flow.

## 5. Consequences

- Every block and review the product ever shows can be traced to one pure
  function with a table of tests behind it.
- The LLM in Unit 6 plugs into `strictest`, which is already proven never to
  loosen a decision.
- Unit 4 inherits a precise list of mandate fields the schema must hold.

## 6. Revisions from the Reviewer phase

- **Merchants must be plain ASCII domain names** (A6 tightened). Letters,
  digits, hyphens and dots only, checked in both allow and deny mode, and
  for mandate lists at creation. This closes deny-list bypasses with a port
  (`casino.example:443`), a path, or a look-alike letter from another
  alphabet. The merchant is still the agent's claim; the binding check is
  the card's merchant lock in Unit 8.
- **The budget sum is compared as raw bigints**, so an absurd amount from an
  agent produces `over_period_budget`, not an out-of-range error.
- **Recorded merchant strings are bounded** to 253 characters.
