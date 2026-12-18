# Unit 30: Reading uploaded papers in the worker (ADR 0018, 4.11)

## What was built

A paper someone uploads (invoice, receipt, payee list, bank statement,
business paper) is now read by Claude in the worker, and the fields it finds
are saved as a suggestion on the document for a person to confirm.

- Migration `0037_paper_reads.sql`:
  - `documents.read_attempts` (0 to 3) and `documents.read_leased_until`.
    The app can't change either; only the worker functions can.
  - The column guard on `documents` now allows those two columns, and a new
    trigger keeps them honest: leaving `pending` clears the lease, going
    back to `pending` resets the tries and the lease, and an insert always
    starts at zero.
  - Worker functions (security definer, granted to `ase_app` only):
    - `app.claim_paper_reads(limit, lease_ms, now)`: up to 10 uploaded,
      pending papers across workspaces, each leased for the given time.
    - `app.paper_read_finished(id, outcome, suggestion, retry_at)`:
      `done` saves the suggestion, `failed` and `skipped_cap` mark it so,
      `retry` waits until `retry_at`, and the third try that would retry
      fails instead. An unknown outcome raises.
    - `app.paper_reads_due(now)` for the heartbeat's guard.
- Application (`documents/reading.ts`), `readPapers`:
  - Claims 2 papers a round with a 2 minute lease.
  - Checks the monthly Claude spend cap once a round; if it is spent, the
    papers are marked `skipped_cap` without a call.
  - Downloads each file, refuses it if it is too big, and checks its size
    and SHA-256 against what the upload recorded. A mismatch fails it.
  - Asks the reader, records the call's cost as soon as usage is known
    (`document_read`), then scrubs anything that looks like a card number
    from the answer (13 to 19 digits that pass the Luhn check become
    `[card number removed]`, in strings and in numbers).
  - Gives up the round with under 1 s left and leaves the rest for later.
- Adapters:
  - `claudePaperReader`: Claude Haiku 5.5 (`claude-haiku-5-5`), thinking
    off, effort low, one JSON schema per paper kind through structured
    outputs, no retries inside the call. PDFs go as a document block, PNG
    and JPEG as an image block, CSVs as escaped text cut at 500 rows or
    100,000 characters (then marked `partial`). The answer is cut back to
    the schema's fields, each text kept to 200 characters, lists to 200
    items, and a bank statement keeps only the last 4 digits of the
    account.
  - `supabaseFileFetcher`: downloads from the `documents` bucket with
    `SUPABASE_SECRET_KEY`, stops at the size cap, refuses redirects.
  - `nodeBytesHasher` (SHA-256) and `postgresPaperReadOutbox`.
  - Pricing: Haiku 5.5 prompts over 100,000 input tokens are priced at the
    long-prompt rate ($0.50 / $2.50 per million).
- The worker tick (`/internal/worker/tick`) reads papers after jobs and
  webhooks when at least 10 s of its 26 s are left, for at most 20 s, and
  reports `papersRead`, `papersFailed`, `papersSkipped`, `papersRetrying`.
  Without `ANTHROPIC_API_KEY` or `SUPABASE_SECRET_KEY` the papers stay
  pending.
- `db/ops/worker-tick.sql`: the heartbeat also calls the API when a paper
  is waiting to be read. Not applied to ase-dev.
- `.env.example`: `SUPABASE_SECRET_KEY`.

## Decisions to check (architectural assumptions)

1. **Which model reads papers.** Haiku 5.5, at about $0.001 a paper. Opus
   5.5 would read hard scans better, at about $0.04 a paper, so the $10
   monthly cap would cover about 250 papers. Changing it is one constant.
2. **Where reading runs.** In the API's worker tick, which Supabase Cron
   calls, so nothing new runs on a schedule on Vercel. Alternative that
   follows "Supabase first" more closely: a Supabase Edge Function, which
   has the storage key built in and a longer time limit (about 150 s). I didn't pick it because the reader, the cap and the ledger
   of Claude calls all live in the TypeScript packages, and a second
   runtime (Deno) would need its own copy of them.
3. **A new secret on the API.** `SUPABASE_SECRET_KEY` (a new `sb_secret_`
   key, or the legacy service_role key) is used only to download papers.
   It is sent in the `apikey` header, plus `Authorization: Bearer` when it
   is a legacy JWT. I checked this against Supabase's docs but have not
   tried it against ase-dev.
4. **Vercel's time limit.** I could not confirm the free plan's limit for
   this function, so the tick keeps all its work under 26 s, and pg_net
   waits 30 s. A long payee list may not finish inside the 20 s; it is then
   retried, and after three tries it fails.
5. **Images over Claude's size limit** (about 7.5 MB before encoding) fail
   without a call. Shrinking them first is possible but not built.
6. **Long CSVs are cut** at 500 rows or 100,000 characters and the
   suggestion is marked `partial`, so the screen can say so.
7. **Card numbers are scrubbed** by the Luhn check. An invoice number of 13
   or more digits that happens to pass the check would be scrubbed too.
8. **The spend cap is checked once a round,** so the two reads in a round
   can go a little past it.
9. **Nobody is told when a read finishes.** The document's state changes;
   a notice to the uploader is not built.
10. **The file is checked** against the size and SHA-256 the upload
    recorded, so a file swapped in storage after upload is not read.
11. **Three tries,** 5 minutes then 30 minutes apart. A lasting API error,
    a refusal or an answer that isn't the schema fails at once.
12. **Storage answering 400 or 404** is treated as "not there yet" and
    retried, because Supabase answers 400 for some missing objects.
13. **Long prompts are priced at the higher rate for the whole call.** If
    Anthropic only charges the higher rate on the tokens past 100,000, the
    ledger overstates the cost slightly, which keeps the cap on the safe
    side.

## Tests

- db: `paper-reads.test.ts` (12): claim across workspaces, lease, limit,
  every outcome, the third try, reset to pending, finished papers left
  alone, unknown outcome, the app denied the new columns.
- application: `reading.test.ts` (15): happy path, cap, size and hash
  checks, retries, refusals, scrubbing, running out of time.
- adapters: `paper-reader.test.ts` (10) with the real SDK and a fake
  network, `supabase-file-fetcher.test.ts` (5), long-prompt pricing.
- api: `paper-reads.test.ts` (6), including a full read through the worker
  tick and the cost recorded.

## Not done here

- Applying 0031 to 0037 and the new `worker-tick.sql` to ase-dev: waits on
  your yes. `WEBHOOK_SECRET_KEY` and `SUPABASE_SECRET_KEY` must be set on
  the API first.
- A notice to the uploader, shrinking big images, and a "read again" button.
