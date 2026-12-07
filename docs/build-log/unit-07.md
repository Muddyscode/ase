# Unit 7: A price in naira, held for 60 seconds

## What was built

- **Every dollar card payment now has a naira price** (ADR 0008). The rate
  comes through an `FxProvider` port; today that is a mock at N1,600.00 per
  dollar (sandbox data, settable with `MOCK_FX_NGN_PER_USD`). $20.00 costs
  N32,000.00, worked out in whole numbers and rounded up to the next kobo,
  so a card is never short by a fraction.
- **A quote lives 60 seconds.** Approved payments lock it in the same
  transaction as the decision. Payments waiting for a person keep it
  unlocked, as the price they were shown. Blocked payments get none.
- **Expired quotes are rejected** (the first half of the done-when). The
  code refuses to lock one, and so does the database: at exactly 60 s it
  can still be locked, one millisecond later it cannot.
- **A rate that moves beyond the tolerance sends the payment back to a
  person** (the second half). When a person approves later, `relockFxQuote`
  quotes again and compares with the first quote. Within the workspace's
  tolerance (2% unless the owner changes it) the new price is locked;
  beyond it, nothing is locked and a new decision says why. Only the quote
  the person accepted can be locked at the new price.
- **A thirteenth check, `fx_rate`.** It can only pass or ask a person, so
  the property test that proves no decision is ever loosened now covers
  all thirteen. No rate (feed down, slow, stale, nonsense) means a person
  decides.
- **Migration 0012** on ase-dev: where each rate came from and when, at
  most one locked quote per payment, quotes on card payments only, and the
  database checks the naira sum itself.
- **API:** intents gain an `fx` field with the rate, both amounts, expiry
  and lock time.
- Tests: 885 across the repo (domain 395, db 203, application 87, api 66 of
  which 5 run only on real Postgres, config 42, adapters 40, contracts 34,
  web 18).

## What went wrong, and what it taught

1. **A rule must hold on every path to the same result.** The review found
   that after a price moved too far, a second "approve" a second later
   locked that moved price: the tolerance was checked when a new quote was
   written, but not when an existing one was locked. A double-click would
   have done it. **Lesson: list every way to reach an outcome ("locked"),
   and check the rule on each.** Now only the exact quote a person accepted
   can be locked at a moved price.
2. **A test that cannot fail proves nothing.** The test of ten approvals at
   once passed even with the lock removed, because the ten requests
   finished one after another. A small pause that holds them all at the
   same point made them truly collide; without the lock the database then
   refuses nine of them, and the test fails as it should. **Lesson: break
   the code on purpose once, and watch the test go red.**
3. **Units are where arithmetic goes wrong.** A test comment said one cent
   at N1,600 is 16 kobo; it is 1,600 kobo (N16). The code was right and the
   test caught the comment. **Lesson: write the units next to every number
   in money code, and let a test check the example.**
4. **Clocks disagree.** Two servers can be a few milliseconds apart, and a
   strict "not before the quote existed" check would have failed a valid
   approval. The lock time now never goes before the quote's own.

## Numbers

`pnpm --filter @ase/api bench`, against Postgres 16 on the cloud machine,
as ase_app, 300 requests per path. Unit 6's code was measured the same way
on the same database for the "before" column.

| What                                              | Round trips (before, after) | p95 before | p95 after                     |
| ------------------------------------------------- | --------------------------- | ---------- | ----------------------------- |
| Hard block (no quote)                             | 13, 13                      | 12.7 ms    | 11.0 ms                       |
| Cached intent check (quote written)               | 15, 16                      | 18.1 ms    | 16.1 ms                       |
| Claude asked (quote written)                      | 24, 25                      | 30.6 ms    | 29.7 ms                       |
| Same three, 1 ms per round trip (Unit 6 measured) | 35 / 41 / 62 ms             |            | 35 / 45.5 / 66.5 ms           |
| Claude at its full 1.5 s, 1 ms trips              |                             | 1,577 ms   | 1,580 ms                      |
| Re-quote and lock (a person approving)            | 9                           |            | 6.6 ms; 17.4 ms at 1 ms trips |
| Quote, lock, check and tolerance, pure code       |                             |            | 1.1 microseconds              |
| Reading an intent's quote (index scan)            |                             |            | 0.14 ms                       |

Locally the extra insert is lost in noise; with 1 ms per round trip it
costs about 4 ms. Targets: 800 ms on the hard rules alone, 2.5 s with the
intent check.

**No optimisation was made, on purpose.** Folding the quote insert into
the decision insert would save one round trip, about 1 ms against a 2.5 s
budget, and make the code harder to read. Watch item: a real FX provider
must answer from a cache in its adapter, because the rate is read before
every card decision.

## One line to post

Our agents pay in dollars from a naira wallet, so every payment now
carries a naira price that holds for 60 seconds, and if the rate moves
more than the owner allows before a human approves, it goes back to the
human.
