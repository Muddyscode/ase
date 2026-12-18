# Unit 35: The five payment assumptions, settled the safer way

Michael's answer on the five assumptions from unit 34 (18 December): "do
the secure and right thing or choice". Each was looked at again on that
basis. Two change, three stay, and the reasons are below.

## 1. Repeat-request keys stay per person (no change)

The stored key is `<user id>:<key>`. Keyed per workspace instead, a payer
who sent the same key as an owner would be answered with the owner's
payment: its payee, amount and status, which they did not prepare. That is
a leak and a wrong answer. Payment providers scope keys to the caller for
the same reason. Two people who really pay the same bill twice are still
held by the approval ladder and are both in the activity log.

## 2. Version numbers across currencies: changes, needs a database change

Today trigger 0007 makes a new version start no earlier than the agent's
newest version in any currency. So when a dollar rule set is scheduled to
start next week, a naira change made today, including a tighter limit,
waits until next week, and the looser naira rules keep applying. That is
not safe. The fix keeps one version counter per agent (the race guard of
0007 stays) but compares start times within one currency only. This needs
migration 0039, which waits for Michael's yes. See the pull request for
unit 35b.

## 3. Who can prepare: the database will match the API (needs a database change)

ADR 0016 rule 5 gives preparing payments to owners and payers. Approvers
approve; they do not prepare. The API already refuses approvers; trigger
0023 still lets them. Migration 0039 narrows the trigger to owners and
payers so the database holds the rule even if the API is ever wrong.

## 4. A workspace pause still doesn't hold desk payments (no change)

This is Michael's own rule 23 in ADR 0016: "People can still prepare and
approve payments while the agent is paused." A pause is the brake on the
agent. A desk payment still goes through every rule and still goes to a
person whenever the ladder says so. Holding desk payments too would also
leave a one-person household unable to pay at all during a pause, because
nobody approves their own payment (rule 7).

## 5. The agent's own views: changed (this unit)

An agent can have a rule set in each currency. The test seed's agent has
both, so this is not theoretical. `GET /v1/budget` used to show whichever
rule set was newest, so such an agent saw only its naira budget and never
its dollar one.

- `GET /v1/budget?currency=NGN|USD` picks the rule set. Without it, an
  agent with one rule set gets that one, as before. An agent with two gets
  400 `validation_failed` with details `{ field: "currency", currencies }`
  instead of the wrong currency's limits.
- `GET /v1/payees` (agents) reads the naira rule set by name. Saved payees
  are paid by transfer or bill, and only a naira rule set can allow those
  (migration 0004).
- The MCP tool `check_budget` takes an optional `currency`.
- The view store no longer has a "newest in any currency" read: every
  caller names the currency.

## Tests

- `packages/application/src/agent/agent-tools.test.ts`: a rule set in each
  currency asks which; each one is read when named; a currency the agent
  hasn't got is "none"; payees read the naira set beside a dollar one.
- `apps/api/src/v1/auth.test.ts` (PGlite): the seeded agent, with both, is
  asked to name one; each currency answers 200 in its own currency; EUR is 400.
