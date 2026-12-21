# Unit 61: An owner's yes past a hard limit, for one repeating date

Michael's rules of 21 December: a repeating payment that a hard limit would
stop waits for a person instead of failing, and an owner can approve that
one date past the limit. Migration 0048 (needs 0043).

## Rules

1. **Three days before a date**, at 09:00 Lagos time, the runner plans it and
   runs the engine's rules on it as if paying at 09:00 on the day, with
   nothing written. If a limit would stop it, owners and approvers hear which.
   The reminder the day before says so again.
2. **Limits an owner can pass:** the most for one payment, the daily, weekly
   or monthly budget, the number of payments an hour, and the allowed hours.
3. **Limits nobody can pass:** a payee that isn't allowed, a payee still in
   its waiting period, a paused agent (the payments desk), no rules in force.
   The warning names them and offers no yes. On the day the engine refuses
   the payment as before, and that counts as a failure.
4. **On its day**, the runner looks first. A date that only passable limits
   stop is held: no payment is made, so no blocked payment is on the record.
   If a limit appears only when it pays (say the budget was used up in the
   meantime), the blocked payment is held the same way.
5. **A held date** is looked at again every 4 hours, and owners are reminded.
   If someone raised the limit, it pays at that look. If something nobody can
   pass now stops it, the date fails. If the payment is paused, the date is
   skipped.
6. **After 72 hours** with no yes, the date is declined. It does not count
   toward the 3 failures in a row that pause a repeating payment, and the
   next date is not changed.
7. **An owner's yes** covers that date and the limits that stopped it, nothing
   else. It is given on the repeating payments screen (owners only; the
   database checks the role again). The runner pays at once. A second yes
   with nothing new to cover is refused (409).
8. **The payment carries the yes**, so the engine passes exactly those limits
   for that payment, and any later decision on it judges it the same way. The
   check reads `single_payment_cap:pass:passed_by_owner`.
9. **The receipt records it**: `intent.owner_pass` holds the limits and the
   owner's id. Receipts without one read exactly as before.

## Where it lives

- Domain: `PASSABLE_LIMITS`, `applyOwnerPass`, `limitsStopping` in
  `policy/hard-rules.ts`; `upcomingStep` and `heldStep` in `repeating/runs.ts`.
- Application: `previewSpend` (runs the rules, writes nothing), the runner's
  `check` step, `passRepeatingDate`.
- API: `POST /v1/repeating-payments/{id}/pass-limit`; `limitCheck` on each
  repeating payment.
- Web: the card on screen 31 shows the warning or the hold, when it is
  declined, and, for owners, "Approve this date past the limit" with one
  confirm step.

## Database (0048)

- Runs: a `held` state; `reminded_at`, `held_since`, `held_notice_at`,
  `limits_stopping`, and the yes (`pass_limits`, `pass_by`, `pass_at`).
  Up to 6 attempts per date, so a held date can still be tried.
- `app.pass_repeating_date(user, run)`: owners of the workspace only, for a
  date not yet paid that a limit stops. A trigger refuses any other way of
  writing the yes.
- Payments: `owner_pass_limits` and `owner_pass_by`. A trigger checks that an
  owner gave that yes through the function, for the very date the runner's
  key names, covering those limits. A payment never changes after it is made.

## Assumptions to check

1. **Owners only** give the yes. Approvers hear about the limit but can't
   pass it.
2. **The yes covers the limits seen at the time.** If a new passable limit
   appears after the yes (say the hourly count), the date waits again and an
   owner says yes again.
3. **72 hours count from when the date began waiting**, not from midnight.
4. **No new money check**: the yes passes the limits, but the date still
   needs a person's approval if its amount is above the approved amount
   (rule 5 of 18 December), as before.
