# Unit 32: Console sandboxes and Claude (ADR 0018, 4.10; screens 35 to 37)

## What was built

The console app needs three screens that only the older `/v1/admin` routes
served: sandbox requests (35), people and sandboxes (36), and Claude and
limits (37). They are now under `/v1/console`, behind the console session
(aal2, 8 hours, 30 idle minutes), with the same database functions and the
same action log as before.

- `GET /v1/console/sandbox-requests?status=waiting|approved|rejected`
  (default `waiting`). At most 100, not paged.
- `POST /v1/console/sandbox-requests/{id}/approve`: 201 when it made the
  sandbox, 200 when it was already made (the same workspace).
- `POST /v1/console/sandbox-requests/{id}/reject` `{note?}`: 204. Deciding
  twice: 409.
- `GET /v1/console/sandboxes`: each sandbox with its owner, status, daily
  limit, payments today and this month, Claude calls and spend this month.
- `POST /v1/console/sandboxes/{id}/pause|resume|remove`: 204.
- `POST /v1/console/sandboxes/{id}/limit` `{dailyLimit: 1 to 500}`: 204.
- `GET /v1/console/claude` and `PUT /v1/console/claude`
  `{monthlyLimit?, checksEnabled?}`: whether checks run, the monthly limit,
  this month's spend (all and sandboxes only), calls and tokens.
- Contracts in `v1`: `consoleSandboxRequest*`, `consoleSandbox*`,
  `consoleClaude*`.

## Decisions to check (architectural assumptions)

1. **Money is US cents in the console,** `{minor, currency: "USD"}`, like
   the overview's Claude spend, rounded down from the micro-dollars the
   database keeps. The limit is set in cents too. The older admin routes
   still speak micro-dollars.
2. **"waiting" instead of "pending"** on the wire, the same word the key
   requests use. The database keeps `pending`.
3. **No reason is asked** for pausing, removing, changing a limit or the
   Claude settings, because the database functions behind them don't take
   one. Every change is still in the action log. Plans and audience
   changes keep their required reason.
4. **`/v1/admin` stays** until the console app replaces `/app/admin`; then
   both go in the same change.
5. **Screen 58 (console payments) is not built.** No rule says what an
   operator may see of a workspace's payments, and rule 47's log and the
   "no amounts" request log suggest little. I'll build it from the Figma
   screen once I have it, and ask you first if it shows amounts or payees.

## Tests

- api: `console.test.ts` gains 3 tests: the request queue (list, approve
  twice, reject twice, bad status), sandbox controls (pause, limit, bounds,
  unknown sandbox, the action log), Claude settings in cents (bounds, empty
  body), and a non-operator refused.
