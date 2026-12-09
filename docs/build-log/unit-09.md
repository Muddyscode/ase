# Unit 9: Hearing back from the providers

## What was built

- **Webhook intake** (ADR 0010). `POST /v1/webhooks/:rail/:provider` and
  `POST /v1/webhooks/card/:issuer/authorise` on the hosted API. Each
  provider's signature is checked first (HMAC-SHA256 for the mocks,
  HMAC-SHA512 for Monnify), the body is read up to 64 KB and no further,
  and the event is stored once: `webhook_events` refuses the same
  provider and event key twice.
- **Settlement.** A stored event becomes ledger postings in the worker,
  never in the request:
  - **cards:** capture posts the charge, refund posts it back, a card
    that is never captured within seven days is voided and its hold
    released;
  - **transfers and bills:** a webhook is only a hint. The worker asks the
    provider again by reference, and only that answer moves money. The fee
    the provider charged is posted, capped at the ₦100 reserve; a higher
    fee goes to a person.
  - **reversals:** a settled transfer the provider later reverses goes to
    `needs_attention` with the money posted back.
- **Three walls against a double effect:** the unique webhook key, unique
  settlement rows, and the status guard (a payment can only move from the
  status it was read in). Each would stop a replay alone.
- **A hosted worker tick.** `POST /internal/worker/tick`, behind a secret of
  at least 32 characters compared in constant time. `db/ops/worker-tick.sql`
  schedules it every 30 seconds with pg_cron; it waits for the secret in
  Supabase Vault before it is applied.
- **Mock rails that talk back:** signed deliveries, captures, refunds,
  reversals, fees, and duplicate or out-of-order delivery on demand.
- **Migrations 0015** (settlement tables and functions) **and 0016**
  (three lookup indexes), both on ase-dev.
- **The done-when: a replay proof.** Every run delivers each event several
  times, in shuffled order, and redelivers old ones later. 500 runs on the
  memory store, 20 through the real SQL on PGlite, 50 on real Postgres in
  CI. Result: **0 double effects**, and every ledger balances. With all
  three walls switched off on purpose, 296 of 300 runs went wrong, so the
  test can fail.
- Tests: 1,070 across the repo (domain 436, db 243, application 136, api 74
  of which 5 run only on real Postgres, adapters 64, config 42, contracts
  34, worker 23 of which 2 run only on real Postgres, web 18).

## What went wrong, and what it taught

1. **Order is not guaranteed.** A refund can arrive before the capture it
   undoes. The first version dropped it, and the money was lost from the
   books. Now a refund that comes too early waits a minute and tries again.
   **Lesson: never assume messages arrive in the order things happened.**
2. **A hint you drop is a fact you lose.** A reversal webhook was marked
   done after one failed question to the provider. Now it stays queued until
   the provider gives a clear answer, and after eight tries a person is
   told. **Lesson: only mark work done when it is done.**
3. **The wrong card.** When an extra card had been opened and closed, the
   worker sometimes looked at that one and voided a payment whose real card
   was still live. The chaos test caught it. **Lesson: when there can be
   more than one of a thing, say exactly which one you mean.**
4. **The database caught an old bug.** Failure codes like
   `unconfirmed_after_30_min` broke a check that allows only letters and
   underscores. The memory store had not enforced it, so Unit 8's tests
   never saw it. The memory store now enforces it too. **Lesson: a fake
   must keep the same rules as the real thing, or it hides bugs.**
5. **The review found three things a test would not.** A provider could
   report any fee and we would post it; the mock rails' public secret would
   have been accepted in production; and a huge request body would have been
   read in full. All three are fixed. **Lesson: tests check what you
   thought of. A review asks what you did not.**

## Numbers

Measured on local Postgres 16, with 500k payment attempts, 750k settlement
rows and 300k cards.

| Query                         | Before | After 0016 |
| ----------------------------- | ------ | ---------- |
| Which workspace owns an event | 32 ms  | 0.14 ms    |
| Settlement rows of a payment  | 28 ms  | 0.09 ms    |
| Cards of a payment            | 16 ms  | 0.11 ms    |

The first runs on every webhook and every matching tick, so it was the one
that mattered. A three-column index was as fast but 39 MB against 28 MB,
so the smaller one was added. Nothing else was changed.

## One line to post

Every payment message now arrives twice, late and out of order on purpose,
and the books still balance to the kobo.
