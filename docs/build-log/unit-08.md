# Unit 8: Money that moves exactly once

## What was built

- **A worker that carries an approved payment out** (ADR 0009). Approval
  writes a job into an outbox table in the same transaction (a trigger
  does it), so a payment can never be approved and then forgotten. The
  worker in `apps/worker` claims due jobs, works each one, and leases it
  while it does: a worker that dies mid-job loses its lease and another
  picks the job up.
- **Rail adapters, on mocks.** Three mock card issuers, two mock transfer
  providers and one mock biller sit behind `IssuerAdapter`,
  `TransferAdapter` and `BillAdapter`. They can be told to time out, lose
  their answer, fail, or answer twice. Monnify comes later, through the
  same port.
- **A router and a circuit breaker per provider.** Providers are ranked by
  their recent success and speed; one that keeps failing is skipped for a
  while, then given a single trial call.
- **The core rule: write first, then call.** Every call to a provider is
  recorded as `unknown` before it is made. If the answer is lost:
  - a **card** that may exist is looked up, and any extra card is closed
    by a `close_card` job that never gives up;
  - a **transfer or bill** is asked about by its reference (10 s, 30 s,
    2 min, 10 min, then every 10 min) and is **never sent again**. After 30
    minutes a person is told, and the money stays held.
    The database refuses a second transfer attempt while one is unknown, so
    the rule has two walls: the code, and the schema.
- **Double-entry funding.** The wallet is checked and held under a row
  lock. A sent payment moves the hold out; a failed one releases it.
- **Migration 0013** (outbox, rail_attempts, cards, breakers, failure log)
  and **0014** (a pinned `search_path` that Supabase's linter asked for),
  both on ase-dev.
- **Chaos tests, the done-when.** 1,000 runs on the memory store, 25 through
  the real SQL on PGlite, and 100 on a real Postgres server with four
  connections racing, in CI. Each run injects timeouts, lost answers,
  crashes before and after commit, and jobs run twice. Result: **0
  duplicate live cards, 0 duplicate transfers, 0 stray card charges
  approved**, and every run's ledger balances.
- Tests: 975 across the repo (domain 425, db 221, application 113, api 66
  of which 5 run only on real Postgres, config 42, adapters 40, contracts
  34, web 18, worker 16 of which 1 runs only on real Postgres).

## What went wrong, and what it taught

1. **Chaos found what reasoning missed.** In 10 of the first 1,000 runs an
   extra card stayed open: the issuer's lookup failed twice and the sweeps
   stopped too soon. They now run until just past the card's 30-minute
   life. **Lesson: when the cost of being wrong is money, let a machine try
   a thousand bad days before a customer has one.**
2. **A test that cannot fail proves nothing (again).** The first PGlite
   chaos run passed while every single payment failed: no duplicates,
   because nothing was ever sent. Two setup bugs hid behind it. Now the
   test also demands that most payments really go through. And I broke the
   rule on purpose: with only the code broken, the database refused 566
   resends; with both walls broken, 46 of 200 runs paid twice, and the test
   went red. **Lesson: check the happy outcome too, and watch the test fail
   once.**
3. **"Not found" is not "never happened".** The review found that a
   provider asked too soon might not have recorded a payment yet. Believing
   that answer and trying again could pay twice. Now a "not found" is
   believed only after 2 minutes, and even then the payment fails rather
   than being sent elsewhere. **Lesson: when a system says "no record",
   ask how long it takes to write one.**
4. **Drivers have opinions.** postgres.js turned a JSON parameter into a
   JSON string, so every job's payload arrived as text and every payment
   failed on the real server only. **Lesson: run the same test on the real
   thing; the fake one (PGlite) did not show it.**
5. **Leftover data lies.** The real-Postgres chaos failed on my machine but
   passed in CI. My database kept cards from earlier runs, and the mock
   issuer reused their names. **Lesson: when local and CI disagree, first
   ask what is different about the starting state.**

## Numbers

Measured on the cloud machine, Postgres 16, as ase_app.

| What                                           | Measured                          |
| ---------------------------------------------- | --------------------------------- |
| 1,000 chaos runs, memory store                 | 1.35 s                            |
| 25 chaos runs through the real SQL, PGlite     | 4.5 s                             |
| 100 chaos runs, real Postgres, 4 connections   | 9.2 s                             |
| One clean card plus one transfer, worker trips | 77 round trips, 41 ms of DB time  |
| Per payment                                    | about 38 round trips, about 20 ms |

**No optimisation was made, on purpose.** The largest groups are the
per-transaction workspace setting (13) and the intent lock (11). Merging
the breaker read and save, and the ledger account creation, would save
about 8 round trips, about 8 ms per payment at 1 ms per trip, against a
provider call that takes hundreds of milliseconds to seconds. Each of those
locks is what keeps a payment from running twice.

## One line to post

I let a machine have a thousand bad days (timeouts, crashes, lost
answers) and it never sent the same money twice.
