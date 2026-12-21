# Unit 47: repeating payments, the payer on the day

Unit 46 made repeating payments that could be set up, approved, paused and
stopped, but never paid. This unit is the runner that pays them: the
reminder the day before, the payment on the day, retries, the receipt, the
pause after three failures in a row, and the pause when a payee's bank
details change. It follows the 15 rules Michael approved on 18 December.
The household home screen is unit 48.

## What it does

- **The day before** (rule 6): at 09:00 Lagos time a reminder goes to the
  owners and trusted approvers: "Rent pays tomorrow. ₦150,000.00 goes out on
  20 December 2026. Pause it before then to skip this date."
- **On the day**: at 09:00 Lagos time the runner makes an ordinary payment
  on the payments desk, prepared in the name of the owner who proposed the
  running terms. Every limit, check and the approval ladder still apply
  (rule 4). The approval given at setup stands for each date up to the
  approved amount, so the date goes without asking while nothing changed
  (rule 3). A bill above its "up to" amount waits for a person (rule 5).
- **After**: a receipt ("Rent is paid") or a problem notice, and the next
  date is planned.
- **Retries** (rule 7): a bank or network error is tried again after 1 hour
  and after 6 more hours, so twice inside 24 hours. A refusal is not
  retried. Either way a notice says what happened.
- **Missed dates** (rule 8): a date that passed while nothing could pay it
  is skipped, never added to the next one.
- **Three failures in a row** (rule 9) pause it with a notice. A paid date
  starts the count again.
- **A payee's bank details change** (rule 10): what pays the old details
  pauses at once, with a notice, until someone approves terms with the new
  details.
- **Pause, resume, stop** (rule 11): a paused date is skipped; a payment
  already sent before a pause or a stop still gets its receipt.
- A new switch in notice settings, "Repeating payments", on by default.
- The minute tick (`POST /internal/tick`) runs the runner before the other
  work, and reports how many it looked at, paid, failed, reminded, and any
  errors.

## How it works

- `repeating_payments.next_run_at` says when to look again. Any status
  change, newly approved terms, or a movement of a payment made for a date
  sets it to now, so nothing waits for the next scheduled look.
- `app.claim_repeating` hands out what is due with a 1 minute lease, so two
  ticks never work on one payment. The runner then works inside that
  workspace as `ase_app`, and `app.release_repeating` sets the next look and
  lets go. A wake that came while it worked is kept when it is sooner.
- `repeating_payment_runs` has one row per date, which makes paying a date
  twice impossible. `repeating_payment_attempts` links each try to its
  payment. The payment's idempotency key is
  `repeating:{id}:{date}:{try}`, so a crash between asking and recording
  finds the same payment again rather than making a second.
- The runner's logic is in `packages/application/src/repeating/runner.ts`
  and `packages/domain/src/repeating/runs.ts` (what happens next to a date,
  and the words of each notice), tested without a database.

## Files

- `db/migrations/0043_repeating_runner.sql`.
- `packages/domain/src/repeating/runs.ts`; `policy/hard-rules.ts` and
  `policy/anomaly.ts` take the standing approval.
- `packages/application/src/repeating/runner.ts`, `ports.ts`;
  `intents/submit-spend-intent.ts`, `intents/decide.ts`, `rails/execute.ts`.
- `packages/adapters/src/postgres/repeating-store.ts`
  (`postgresRepeatingRunnerStore`), `intent-store.ts`, `notices-store.ts`.
- `packages/contracts/src/v1.ts`: the `repeating_payment` notice kind,
  `repeatingId` on notices, and the `repeatingPayments` switch.
- `apps/api/src/deps.ts`, `apps/api/src/internal/worker.ts`.
- `apps/web/app/app/notifications/`: the switch and a repeat icon.
- `db/ops/worker-tick.sql`: the tick's guard also wakes for repeating
  payments that are due.
- Tests: `packages/domain/src/repeating/runs.test.ts` (20),
  `packages/application/src/repeating/runner.test.ts` (26),
  `packages/db/src/repeating-runner.test.ts` (17),
  `apps/api/src/v1/repeating-runner.test.ts` (3, end to end on a real
  database), plus new cases in `hard-rules.test.ts`, `anomaly.test.ts`,
  `desk.test.ts` and `execute.test.ts`.

## Assumptions for Michael

1. **A limit that blocks a date counts as a refusal** (rule 4). A hard limit
   (daily or monthly cap, a blocked payee) fails the date and counts toward
   the three; only the approval threshold and unusual-payment checks make a
   date wait for a person. The sandbox's daily cap is the exception: it is
   treated as temporary and retried.
2. **Approval at setup answers the first-payment-to-a-new-payee check.**
   Otherwise the first date of every new repeating payment would wait.
3. **Dates pay at 09:00 Lagos time**, and the reminder goes at 09:00 the day
   before.
4. **A date a person declines, or whose approval runs out, is not a
   failure** for the count of three. It is marked declined and the next
   date goes ahead.
5. **An owner who left, or no payments desk, count as refusals**: the date
   fails and the notice says why.
6. **A date keeps the terms it was planned with.** If newer terms are
   approved before it pays, it pays only if it is still a date under the
   new terms, and then at the new amount.
7. **Payments waiting for approval are left alone on pause or stop.** A
   person can still answer them in the approvals inbox.
8. **Notices go to owners and trusted approvers**, the people who can pause
   or stop. Each person's switch decides. Failure notices partly overlap
   the "payment problem" notices from unit 44; both are sent.
9. **A refusal from the payment rail is final** (`payout_refused`): such a
   payment now fails without trying the other rail.
10. **0043 replaces 0042's guard** so a stopped payment can still record the
    receipt of a payment sent before the stop.
11. The runner's own status change (a pause after three failures) causes one
    extra look that finds nothing to do. Harmless, and simpler than
    excluding it.
12. Pending terms that pay the old bank details are not paused; they can't
    run until approved, and approving them checks the payee again.

## Before it runs on ase-dev

- **Migration 0043 needs Michael's yes**, after 0040, 0041 and 0042.
- After 0043, apply `db/ops/worker-tick.sql` again so the minute cron also
  wakes for repeating payments that are due.
- Sandbox only, as rule 15 says. Nothing here pays real money until going
  live.
