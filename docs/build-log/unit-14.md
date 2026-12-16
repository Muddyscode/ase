# Unit 14: The data for the rebuild

Numbered 14 because ADR 0013 keeps "Unit 13" for the owner's controls, which
the rebuild now covers. Rename it if you prefer.

This unit is step 2 of the rebuild: the database, from the rules in ADR 0016
and the data design in ADR 0017 (D1, D2 and D3 all option (a)). Every
migration is plain SQL, tested on PGlite and again on real Postgres in CI.

## What was built

| Migration | What it holds                                                        | PR  |
| --------- | -------------------------------------------------------------------- | --- |
| 0020      | Who a workspace is for, onboarding answers, pause and resume         | 11  |
| 0021      | Five roles, naira approval limits, invitations, the last-owner guard | 12  |
| 0022      | The approval ladder, night payments, bank-detail changes             | 13  |
| 0023      | One row per approval answer; the ladder enforced in the database     | 14  |
| 0024      | Uploads: documents, the private bucket, the Claude cap on reads      | 15  |
| 0025      | Notices and each person's choices; the 18:00 daily summary           | 16  |
| 0026      | Plans, the fee per payment, monthly invoices, the billing port       | 17  |
| 0027      | API keys with scopes and limits, key requests decided by you         | 18  |
| 0028      | The Payments desk agent and its two mandates (D1)                    | 19  |
| 0029      | Console sessions and the workspace activity log                      | 20  |

- **Billing stays behind a port.** `packages/application` has the billing
  port; its adapter charges nothing until Bachs is confirmed (rule 38).
- **The Payments desk** (0028). Each workspace gets one keyless agent that
  carries payments a person prepares. It never changes; stopping it is the
  workspace pause. Its default limits wait on your answer in PR 19.
- **Console sessions** (0029). The authenticator code is required, a
  session ends after 30 minutes idle or 8 hours in all, and it ends when the
  person stops being an operator. Supabase's own session limits are a paid
  feature, so the console keeps its own.
- **Activity log** (0029). Pauses, member and role changes, invitations,
  ladder changes, keys and uploads each write one row that never changes.
  Members of the workspace read it; nobody else does.

## Checks

- db 21 files, 468 tests; domain 478; application 197; adapters 88 (1
  skipped); api 125 (5 skipped); worker 27 (2 skipped); web 79; mcp 9;
  contracts 34: all pass.
- Typecheck, lint and prettier clean in every package touched.
- CI applies every migration to a real Postgres server on each PR.

## Not checked

- Nothing from 0020 on is applied to ase-dev yet. On 16 Dec ase-dev had
  0019 and the `ase-worker-tick` schedule, and nothing newer.
- The private documents bucket and its policies only exist on Supabase, so
  that part of 0024 runs for the first time when it is applied there.
- `apps/worker/src/postgres.test.ts` sometimes fails one count (expected 2,
  got 1). It is a timing problem in the test, fixed in a later step.

## Your steps, when you say yes

1. Apply 0020 to 0029 to ase-dev in filename order. 0028 must go in before
   0029, so PR 19 has to merge first.
2. Apply `db/ops/daily-summary.sql` (after 0025) and
   `db/ops/monthly-invoices.sql` (after 0026). Both are Supabase cron jobs,
   so nothing new runs on Vercel.

## Next

Step 3 is the API: payments through the desk, the pause wiring, key scopes
and limits, and decisions apart from approvals.
