# Unit 46: repeating payments, the backend

Michael approved the 15 rules for repeating payments on 18 December
("Approve these rules"). This unit is the backend: the rules, the tables,
setting one up, approving, changing, pausing, resuming and stopping. Nothing
here pays yet. The runner that pays on the day, retries and sends the
reminders is unit 47; the household home screen is unit 48.

## What it does

- An owner sets one up: a transfer to a saved bank payee, or a bill to a
  saved biller, weekly, monthly or yearly from a start day, ending never, on
  a date, or after a number of payments. Naira only (rules 1, 2, 12, 13).
- A bill that varies has a usual amount and an "up to" amount. Anyone who
  controls it can set the amount for one coming date; above the "up to"
  amount, that date waits for a person (rule 5).
- Dates are counted on Lagos days. A monthly date on the 29th, 30th or 31st
  falls on the last day of a shorter month, and the next month goes back to
  the day it was set for (31 Jan, 28 Feb, 31 Mar, 30 Apr). A yearly 29
  February falls on 28 February in other years (rule 2).
- Approval happens once (rule 3). At or under the owner's own line it runs
  at once; above it, it goes through the same ladder as a one-off payment of
  the same size, answered by someone other than the person who set it up.
- Any change to payee, amount, "up to", schedule or end is new terms that
  are approved again. While new terms wait, the approved ones keep running.
- The owner or an approver pauses, resumes or stops it at any time (rule 11).
  A stop is final, and rows are never deleted.
- A pause for new bank details needs those details confirmed before it
  resumes (rule 10). A resume after 3 failures starts the count again
  (rule 9).
- `GET/POST /v1/repeating-payments`, `GET /v1/repeating-payments/{id}`, and
  `POST .../{id}/terms`, `/answer`, `/date-amounts`, `/pause`, `/resume`,
  `/stop`.

## Files

- `packages/domain/src/repeating/repeating.ts`: Lagos days, the schedule
  (`dueOn`, `nextDue`), checking terms, what changed, the amount for a date,
  the moves between states, what a failure leads to.
- `db/migrations/0042_repeating_payments.sql`: `repeating_payments`,
  `repeating_payment_terms`, `repeating_payment_answers`,
  `repeating_payment_date_amounts`, the triggers that check every rule again,
  RLS.
- `packages/application/src/repeating/`: ports and the use cases.
- `packages/adapters/src/postgres/repeating-store.ts`.
- `packages/contracts/src/v1.ts`: the requests and `repeatingItem`.
- `apps/api/src/v1/repeating.ts`, wired in `deps.ts` and `create-app.ts`.
- Tests: `packages/domain/src/repeating/repeating.test.ts` (39),
  `packages/db/src/repeating-payments.test.ts` (24),
  `packages/application/src/repeating/repeating.test.ts` (23),
  `apps/api/src/v1/repeating.test.ts` (10).

## Assumptions for Michael

1. **The owner's own line is the payments desk's naira approval threshold**
   (₦600,000 unless changed in the rules). Setup or a change at or under it
   runs at once. Above it, it needs a yes from someone else, judged on the
   most a single date can be (the "up to" amount for a bill that varies).
   Above ₦5,000,000 the ladder's usual rule applies: an owner answers first
   and the person needs a fresh sign-in.
2. **"Trusted approver" is the approver role.** Owners and approvers pause,
   resume, stop, answer and set a date's amount. Only owners set one up or
   change it. Payers and finance viewers can see them; developers can't.
3. **One change waits at a time.** A second change while one waits is
   refused; wait for the answer, or stop it and set up a new one. A declined
   change leaves the old terms running. A declined first setup ends it.
4. **"After a number of payments" counts every payment made**, across all
   versions of the terms, so a change doesn't reset the count.
5. **Bills that vary pay their usual amount** unless a person sets the amount
   for that date. There is no biller amount lookup yet, so the app can't read
   this month's bill by itself.
6. **Bank details change by replacing the payee**, because payees are never
   edited. If the payee was replaced, the repeating payment needs its terms
   changed to the new payee (approved again) before it can resume.
7. **Agents can't set one up.** Agent keys get 403 here. A suggestion from the
   agent is for a later unit.
8. **The runner (unit 47) never overrides a hard limit.** If a date would break
   the day's or month's limits, it is held for a person and nobody is charged.
   It will pay at 09:00 Lagos time, so night-time rules never block it, and
   retry a bank or network error at 1 hour and 6 hours.
9. **Database update 0042 needs your yes** before it goes on ase-dev, like
   0040 and 0041.
