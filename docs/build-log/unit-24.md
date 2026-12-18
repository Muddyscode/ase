# Unit 24: notices (ADR 0018, 4.7)

## What was built

- `GET /v1/notifications`: the asking person's notices in this workspace,
  newest first, a page at a time (`before`, `limit` 1 to 50), with the
  unread count.
- `POST /v1/notifications/read`: `{ "ids": [...] }` (1 to 50) or
  `{ "all": true }`. Answers how many it marked and how many are still
  unread. Ids that are already read, unknown or someone else's change
  nothing.
- `GET` and `PUT /v1/notification-preferences`: the four switches
  (approvals waiting, daily summary, payment problems, product news).
  No saved choice answers the defaults from rule 30. `PUT` takes all four.
- Every role has notices. An agent key gets 403.
- Application: `listNotices`, `markNoticesRead`, `getNoticePreferences`,
  `setNoticePreferences` and the `NoticesStore` port. Adapters:
  `postgresNoticesStore`. Every query names the person as well as the
  workspace, so nobody reads or marks another's notices.

## Needs your yes

- **Migration 0032** lets the API mark notices read:
  `grant update (read_at) on public.notifications to ase_app`. 0025 gave
  that right only to a signed-in person, but people reach the database
  through the API, which connects as `ase_app`. The 0025 triggers still
  hold (read once, at the time it happens). Until 0032 is on ase-dev,
  marking read there answers 500; everything else works. I haven't applied
  it. 0031 is also still waiting.

## Assumptions to check

1. **Contract additions:** `markReadResponse` (`marked`, `unread`) and the
   types `NotificationItem`, `NotificationsResponse`, `MarkReadRequest`.
   ADR 0018 didn't say what mark-read answers.
2. **A body that doesn't match the schema is 400**, the same as every
   other person route (`readBody`).
3. **Notices are per workspace.** A person in two workspaces sees each
   workspace's notices with its `X-Workspace` header, as 0025 stores them.

## Checks

- application 294 (+3), api 198 (+6 skipped) including 6 new PGlite
  tests. Typecheck and lint clean; prettier clean.

## Fix after review

- The notices list now orders and compares at millisecond precision, the
  precision its cursor carries, as the approvals inbox already did. Before,
  two notices made in the same millisecond could be skipped between pages.
  Found by a test that failed now and then.
