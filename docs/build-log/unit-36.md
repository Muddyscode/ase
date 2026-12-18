# Unit 36: onboarding flow (screens 39 to 45), working shell

The Figma frames could not be read (both Figma accounts are at the Starter
plan's call limit), so this unit builds everything that does not depend on
the look. The screens get their final look once the frames can be read.

## What it does

- `/welcome`, its own page. Only the owner of a workspace that is not set up
  yet sees it. Others go to `/app`, `/access` or the admin page.
- Steps by who Àṣẹ is for, from the spec's onboarding table:
  - founder 39, 40, 43, 44, 45
  - business 39, 41, 43, 44, 45
  - household 39, 42, 43, 44, 45
- `app/welcome/_lib/flow.ts` is pure: the questions, the checks for each step,
  categories picked from the step before, and the one request.
- Answers are kept in the browser (`localStorage`, key `ase.onboarding.v1`)
  so a person can leave and come back. Broken or old saved answers start
  fresh.
- Finish sends `POST /v1/workspace/onboarding` once, then invites each
  approver with `POST /v1/invitations`. The join links are shown to the owner
  once, because invitations are not emailed yet (ADR 0018, assumption 5).
- `member-api.ts` gains PATCH and DELETE, the `X-Workspace` header, and
  `workspaceApi` (get, onboard, invite).

## Assumptions for Michael

1. Steps 43 and 44 are stored as answers only. No payees, categories or
   mandate are made from them yet. The spec's "Onboarding setup" row says the
   first mandate should be active at the end; mapping the three power modes to
   a mandate is a business rule for you to set.
2. Payees on step 43 are names typed by hand. CSV import waits for the upload
   pill on these screens.
3. Business power is one setting for the whole business, not one per
   category, and "two people above" is kept as an answer, not an approval
   ladder.
4. Each approver from step 45 is invited as an approver whose limit is step
   44's "most for one payment". A founder's co-founder is invited the same
   way, not as a second owner.
5. Spend bands are placeholders until you set the figures.
6. The dashboard does not send owners to `/welcome` yet: the end to end tests
   use a workspace that is not set up. That comes with the homes (46 to 48)
   and the first day screen (63).

## Checks

- `flow.test.ts`: 9 tests (step order, checks, categories, audience change,
  request shape, naira input, saved answers).
- web typecheck, lint, all web tests, `next build` (lists `/welcome`).
