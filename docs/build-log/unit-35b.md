# Unit 35b: Start times per currency, and only owners and payers prepare (migration 0039)

Two of the five assumptions from unit 35 needed the database to change.
Michael asked for the secure and right choice on each. This unit holds the
change. It is not applied to ase-dev until he says yes.

## What changed

- **Start times are judged inside one currency (assumption 2).** Before,
  `app.mandates_next_version()` refused a new version that started before
  the agent's newest version in any currency. So a dollar rule set scheduled
  for next month held back a tighter naira limit until then, and the looser
  naira limit kept running. That is the wrong way round for a spend limit.
  - The version number still counts across both currencies: the new version
    is the agent's overall newest plus one, or 1 for the first.
  - The "cannot start before" check now compares only with the previous
    version in the same currency.
  - `putMandate` matches it: the floor is `max(now, current.activeFrom)`, so
    a naira change starts now beside a dollar version scheduled for later.
- **Only an owner or payer can prepare a payment in the database
  (assumption 3).** `app.spend_intents_preparer()` used to accept an
  approver too. The API already allowed only owners and payers on the
  payments desk, so the database was looser than the product. It now
  refuses anyone but an owner or payer of the workspace, with "only an owner
  or payer of the workspace can prepare a payment". Rule 7 still holds: the
  person who prepared a payment can't approve it.

Both functions are replaced with `create or replace` and keep
`revoke all ... from public`. No table changes, no data changes.

## Tests

- `guards.test.ts`: a naira version may start now beside a dollar version
  scheduled for later; inside naira the old rule still refuses an earlier
  start.
- `approvals.test.ts`: an owner or payer can prepare; an approver, a finance
  viewer or someone outside the workspace cannot; the preparer still can't
  approve.
- `rules.test.ts`: the naira change saves as version 3 starting now.

## Applying it

1. Michael says yes.
2. Apply `0039_rule_start_per_currency_and_preparers.sql` to ase-dev.
3. Merge the PR.

Applying first keeps production from running code that expects the new
start rule against the old function.
