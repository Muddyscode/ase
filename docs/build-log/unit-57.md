# Unit 57: The 18:00 summary covers sandboxes

Michael, 21 December: the 18:00 summary covers sandbox and live workspaces.

- **0046 (needs Michael's yes on ase-dev)** replaces `app.daily_summaries`
  without 0025's live-only filter.
- A sandbox's summary is titled "Your sandbox agents today" and opens with
  "In your sandbox, no real money moved.", so nobody takes test payments for
  real ones. Live summaries read exactly as before.
- The schedule in `db/ops/daily-summary.sql` is unchanged; only its comment
  now says it covers both. Nothing to re-apply there.

## Assumption for Michael

1. **The sandbox wording.** The extra opening line is mine; say if you want
   other words.

## Checks

- db: `notifications.test.ts` adds a sandbox case; full suite passes.
