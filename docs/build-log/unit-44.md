# Unit 44: Approval and problem notices (ADR 0016 rule 30)

## What it does

- Migration 0040 writes a notice the moment a payment needs someone, in the
  same database transaction that moves the payment. Nothing else has to
  remember to send it: no API call, no worker, no schedule.
- When a payment starts waiting for approval, the people who can give its
  first answer are told: every owner, and every approver whose own limit
  covers it. Above the single-approver maximum only owners are told, since
  the owner answers first.
- When an owner gives that first approval on a payment that needs two, the
  people who can give the second answer are told ("A payment needs the
  second approval").
- When the rules stop a payment, it fails, or its result is unclear, the
  owners and whoever prepared it are told.
- A notice reads like "₦3,500.00 to Rider: Emeka O.: Pay rider for order
  4821." Anything in the task or merchant that looks like a web address is
  written as "(a web address)", because a notice never holds a link.
- Each person's switches still decide (0025): someone who turned approval
  notices off gets none.
- The 18:00 Lagos summary already runs on Supabase Cron on ase-dev
  (`ase-daily-summary`, db/ops/daily-summary.sql). This unit doesn't change
  it.

## Files

- `db/migrations/0040_payment_notices.sql`
- `packages/db/src/payment-notices.test.ts`

## Assumptions for Michael

1. **The person who prepared a payment is never told it's waiting.** They
   can't approve it, so the notice would be noise. They are told if it's
   stopped or fails.
2. **A dollar payment with no locked price tells every owner and
   approver.** Nobody knows its naira value until the price is locked, so
   nobody's limit can be checked yet.
3. **Payment problems go to owners and the preparer, not to approvers.**
   Approvers answer requests; fixing a stopped or failed payment is the
   owner's job.
4. **Notices are written in sandbox and live workspaces alike.** You see
   them while testing.
5. **The 18:00 summary still covers live workspaces only.** It counts real
   money. While every workspace is in sandbox, nobody gets one. Changing
   this is one line in `app.daily_summaries` if you want it in sandbox too.
6. **A notice that can't be written stops the payment's move.** The
   payment and its notice are one transaction, so a notice is never lost.
   The address scrubbing above is there so the only check that could fail
   (no links) can't.
7. **Email waits for a sender.** Each notice already has an `emailed_at`
   column for that later step.
