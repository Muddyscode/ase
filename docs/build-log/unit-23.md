# Unit 23: payments that always need a person (ADR 0016, rule 13)

## What was built

- Domain `withPersonRules`: after the thirteen decision checks, a
  `needs_person` check is added when any of these applies, and an approval
  becomes a review:
  - the first payment to a saved payee (no payment to it has settled);
  - a payment in the ladder's night (22:00 to 06:00 Africa/Lagos by
    default), unless the mandate in force allows night payments;
  - a payment to a payee whose bank details changed within the ladder's
    hold (24 hours by default).

  The check says which reasons applied, the local time and when the hold
  ends. It never loosens: a review or a block stays as it was. Nothing
  applies: the decision is unchanged, so earlier decisions keep 13 checks.

- Application `lastWord`: rule 13, then the pause (rule 21), at the
  decision's own clock. All three places that write a decision use it
  (a hard block, a cached Claude answer, and the finish after Claude).
- The `personRuleFacts` port, read in the same transaction as the
  decision. Postgres reads `app.current_ladder`, the mandate's
  `allow_night`, `app.payee_has_settled` and, for a payee that replaced
  another, its `created_at`. The memory store defaults to a known payee
  and night payments allowed, so use-case tests meet rule 13 only when
  they ask to.
- Order of checks: the thirteen, then `needs_person`, then
  `workspace_paused`.

## Assumptions to check

1. **The night rule covers every rail, cards too.** ADR 0016 says "a
   payment between 22:00 and 06:00", with no rail named. A server bill paid
   by card at 02:00 now waits for a person unless its mandate allows night
   payments. Say if cards should be left out.
2. **"New payee" means no settled payment, workspace-wide.** That is the
   0022 function. The older anomaly check (ADR 0007) still asks a person
   when this agent hasn't paid the target before. The two overlap; I kept
   both because each catches a case the other doesn't (another agent paid
   it before; an earlier payment approved but not settled yet).
3. **A payee with new bank details is a new payee**, so its first payment
   needs a person for two reasons, which the check names.
4. **Night is read at the decision's clock**, like the pause. A payment
   asked at 21:59 that Claude answers at 22:00 needs a person.
5. **Tests on the real clock.** API tests run at whatever time CI runs.
   `freshDatabase({ nightPayments: true })` sets the test database's
   `allow_night` default to true so they don't fail at night; production
   keeps false. The rules test keeps the real default, and the new
   `person-rules.test.ts` checks the real reads.

## Checks

- domain 508 (+8), application 291 (+3), adapters 89 (+1 skipped),
  db 490, api 192 (+6 skipped) including 5 new PGlite tests, worker 27
  (+2 skipped). Typecheck and lint clean; prettier clean.
