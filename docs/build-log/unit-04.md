# Unit 4: Rails, payees and the database

## What was built

- **Rails and payees in the domain (ADR 0004).** Three rails: card (USD),
  transfer (NGN) and bill (NGN). A payee is a bank account or a biller that
  an owner saved, name-checked, and left to cool off (default 24 hours,
  never less than 1) before it can be paid. Payees are never edited; new
  bank details mean a new payee. Hard rule 5 is now "payee allowed": a card
  payment needs an allowed merchant, a transfer or bill needs a saved,
  usable payee the mandate names, and a rail in the wrong currency is
  blocked by rule 3.
- **Fifteen tables in plain SQL (ADR 0005),** in seven migrations, applied
  by our own small runner: each file runs in one transaction, its SHA-256
  checksum is recorded, and an edited file that was already applied is
  refused. Windows and Linux line endings give the same checksum.
- **The database guards money a second time.** Row-level security on every
  table (the app role sees one workspace or nothing; members see only their
  workspaces; anonymous users see nothing). Ledger transactions must sum to
  zero per currency, checked at commit. Financial rows are append-only,
  enforced by triggers. The spend-intent lifecycle is a table of allowed
  moves. Cooling-off is set by the database, not by the caller. Mandate
  versions must arrive in order, so an agent has one active mandate.
- **Tests without Docker.** PGlite runs real Postgres compiled to
  WebAssembly inside the test process. CI also runs every migration on a
  real Postgres 17, twice, and fails if any table lacks row-level security.
- **The landing page got its six photographs,** and a "Customers coming
  soon" band.
- Tests: 312 in `domain` (from 254), 164 in `db` (new).

## What went wrong, and what it taught

1. **A generated column is empty inside a BEFORE trigger.** The payee guard
   compared whole rows, and `account_last4` (computed by Postgres) was still
   null at that moment, so every status change looked like an edit and was
   refused. A test caught it before any real database saw it. **Lesson:
   test the rule that should pass, not only the ones that should fail.**
2. **Tests that pass are not proof.** I broke three rules on purpose (made
   one RLS policy `true`, added a forbidden lifecycle move, switched off the
   zero-sum check) and checked that tests failed. They did. **Lesson: a
   security test you have never seen fail may be testing nothing.**
3. **"One active mandate" was a sentence, not a rule.** The blueprint said
   it; nothing enforced it. The review found that, and migration 0007 now
   does. **Lesson: every "only one" or "never" in a design needs a line of
   code or a constraint behind it.**
4. **The connector could not reach ase-dev.** The Supabase connector here is
   signed in to a different account. The migrations were not applied to
   other projects; you apply them with one command (below).

## Numbers (cloud machine)

- One PGlite database: about 1.7 s to start and about 475 MB of memory,
  even empty. Running all seven migrations on it adds very little.
- `db` tests: 164 in about 10.5 s, almost all of it starting databases.
  They run one file at a time, so memory stays at about one database, which
  matters on a 4 GB laptop. A pre-migrated snapshot would save under a
  second per file, so nothing was changed.
- `domain` tests: 312 in 0.7 s.

## One line to post

The database now refuses to let one business see another's money, even if
our own code forgets to ask.
