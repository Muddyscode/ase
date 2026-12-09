# Unit 10: Receipts anyone can check

## What was built

- **A receipt for every finished payment** (ADR 0011). When a payment ends
  (blocked, rejected, expired, failed, voided or settled), the worker
  writes one receipt: who asked, the mandate, every check and its verdict,
  the exchange rate, each attempt at the provider, the card (last four
  digits only), the settlements and their ledger transactions. Anything
  that happens later (a refund, a reversal) is added as a signed
  **addendum**. The receipt itself is never changed.
- **Three locks on each receipt.**
  - **Canonical text.** The receipt is stored as the exact bytes that were
    hashed, in one strict format: sorted keys, no spaces, every number
    written as text. The same receipt always gives the same bytes.
  - **A hash chain.** Each entry's SHA-256 covers the previous entry's
    hash, so changing or removing one entry breaks every link after it.
    The database recomputes each hash on insert and refuses a broken link.
  - **An Ed25519 signature.** A chain alone can be rewritten end to end by
    anyone who can write to the table. The signature needs a private key
    the database never sees, so a rewrite with fresh hashes is still
    caught.
- **The verifier** checks a chain from the rows alone: every link, hash and
  signature, and that each payment's latest entry still matches what
  happened. It reports the first break precisely, for example
  `BROKEN ... bad_signature at seq 41`.
- **How you reach it:**
  - `pnpm --filter @ase/worker verify-receipts` checks every workspace;
  - `pnpm --filter @ase/worker receipt-key` makes a signing key;
  - `GET /v1/receipts/keys` (public) gives the public keys;
  - `GET /v1/receipts/:intentId` gives an agent the receipt for its own
    payment, with everything needed to check it offline.
- **Sealing runs through the outbox.** Database triggers queue a seal job
  whenever a payment, card, attempt or settlement changes, so a receipt
  cannot be forgotten by a code path that did not think of it.
- **Migration 0017** (the receipt chain).
- **The proof (done-when):**
  - every chaos and replay run now verifies its chain: 1,000 memory runs,
    25 + 20 on PGlite, and 100 + 50 on real Postgres in CI, all with 0
    broken chains;
  - tampering tests: an amount edited with the triggers off is caught by
    the hash; a rewrite with every hash recomputed is caught by the
    signature; a deleted last entry is caught by the completeness check;
  - 17 kinds of tampering, 300 random cases each, in the domain tests.
- Tests: 1,154 across the repo (domain 475, db 261, application 145, api 79
  of which 5 run only on real Postgres, config 45, adapters 68, contracts
  34, worker 29 of which 2 run only on real Postgres, web 18).

## What went wrong, and what it taught

1. **"9" comes after "10".** The query that finds the newest entry turned
   the number into text and sorted it under the same name. In Postgres a
   bare name in `ORDER BY` means the output column, so it sorted text, and
   the 11th receipt in a workspace was refused. The chaos runs never wrote
   more than nine entries to one workspace; the benchmark wrote 10,000 and
   hit it at once. **Lesson: test past the small numbers. A bug that waits
   for the 11th item never shows up in tests that stop at 9.**
2. **Deleting the last entry looked fine.** The first verifier only asked
   "does every finished payment have a receipt?". Delete the last addendum
   and the receipt is still there, so nothing looked wrong. It now asks
   whether each payment's latest entry matches what happened. **Lesson: a
   chain proves what is in it, not that nothing was cut off the end.**
3. **A card added after the receipt.** The chaos test found receipts that
   went out of date: a card or attempt inserted after the receipt changed
   the facts, and nothing queued a new seal. Triggers on those tables fixed
   it. **Lesson: let the database say "something changed", rather than
   every piece of code remembering to.**
4. **One chaos failure we could not reproduce.** One run of the 100
   real-Postgres chaos runs failed once and passed in all 9 runs after it.
   Its output was not saved. It may be the test's chance-based threshold
   or a real race; it stays open, and the next failure will be read in
   full. **Lesson: save the output of every run you might need to
   explain.**

## Numbers

Measured on local Postgres 16, one workspace of 10,000 receipts.

| Step                         | Before       | After     |
| ---------------------------- | ------------ | --------- |
| Read the chain to verify     | 15,278 ms    | 188 ms    |
| Check it (signatures etc.)   | 3,435 ms     | 1,632 ms  |
| Verify 10,000 entries, total | ~18.7 s      | ~1.8 s    |
| Seal one receipt (p50 / p99) | 3.4 / 7.4 ms | unchanged |

- **Reading:** facts were read one payment at a time, 7 queries each:
  70,000 round trips. Now 7 queries per 1,000 payments. Locally that was
  15 s; from a laptop to Supabase, at about 100 ms a trip, it would have
  been about two hours.
- **Checking:** the completeness step looked through every entry for every
  payment (100 million comparisons). It now groups them once. What is left
  is mostly the 10,000 signature checks, about 0.12 ms each, which cannot
  be skipped.
- Sealing was not changed: about 4 ms is small next to a payment.

## One line to post

Every payment now leaves a signed receipt chained to the one before it:
change a single kobo and anyone holding the public key can see where.
