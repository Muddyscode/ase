# Unit 63: authorise a bill once, and Àṣẹ pays it

Michael's rule for version one (29 December): the owner gives Àṣẹ authority
once, for which bill and how much. When the bill comes up inside that, Àṣẹ
pays it with no tap. Outside it, nothing leaves.

The runner from unit 47 was built to do this, but its tests stopped when a
payment was made. This unit adds tests from set-up to the money leaving the
wallet, on the mock rails. They found one fault, fixed here.

## The fault

Every approved payment to a saved payee failed as it was sent. A new payee is
stored as `cooling_off`, and nothing ever moves it to `active`. The rules
don't need that: they go by the time the wait ends (`isPayeeUsable`). But
`payoutTarget` in the Postgres execution store asked for `active`, found no
payee, and failed the payment with `payee_missing`. The chaos tests set the
status by hand, so they didn't see it; they no longer do.

It now refuses only a payee the owner has disabled. The wait still holds:
the rules block a payment to a payee that is still cooling off, before
anything is sent, and `active_from` can never be changed.

## What the tests prove

- **Inside the authority:** two monthly dates of one repeating transfer are
  paid on one yes. Each leaves the wallet once, no one approves anything, and
  the receipt's signature checks out. A bill that changed pays up to its
  "up to" amount.
- **Outside it:** a date above the one-payment limit, and a bill above its
  "up to" amount, send nothing. With no answer they end unpaid, after 72 and
  24 hours.

## Two checks still ask for a person inside the authority

Each is pinned by a test, so a change to it is a choice and not an accident.

1. **The first payment to a payee.** Repeating rule 3 says a date within the
   approved amount needs no new yes, and the anomaly check already counts the
   set-up as that yes. ADR 0016 rule 13 (`needs_person`) does not, so the
   first date waits. The person who set it up can't answer it either, because
   nobody approves a payment they prepared. In a workspace of one person it
   expires after 24 hours. The payee is then still unpaid, so the next date
   waits too, and the bill never pays.
2. **A Claude check that can't answer** (no key, an error, too slow) makes
   the date wait, however well it fits the authority.

## Questions for Michael

1. Should the owner's yes at set-up also count as the yes for the first
   payment? A bank detail change would still hold the payment.
2. Should an authorised bill still go out when the Claude check can't answer?
3. Above the limit, should the date be stopped and the owner told, instead of
   waiting up to 72 hours for a yes?
