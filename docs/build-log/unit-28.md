# Unit 28: Console endpoints (ADR 0018, 4.10)

## What was built

All under `/v1/console`, for operators only. The console app (its own
address and sign-in) will call these.

- `POST /sessions`: starts a console session for an operator who signed in
  with the authenticator code too (Supabase `aal2`). Answers the session id,
  when it ends (8 hours) and the 30-minute idle limit. Not aal2: 401
  `fresh_sign_in_required`. Not an operator: 403.
- Every other route needs the `X-Console-Session` header and a live session
  of the caller's own. The database touches it on every request and ends it
  after 8 hours or 30 idle minutes (rule 46). Missing, ended or someone
  else's: 401.
- `POST /sessions/current/end`: signs out (204).
- `GET /overview`: workspaces, payments asked for today, key requests
  waiting, and Claude spend today in US cents. "Today" starts at midnight
  in Lagos.
- `GET /workspaces` (paged) and `GET /workspaces/{id}`: name, audience,
  sandbox or live, members, paused.
- `POST /workspaces/{id}/audience` `{audience, reason}`.
- `GET /key-requests?status=waiting|approved|rejected` (paged), with who
  asked: email, name, company, and where from (app, public page, onboarding).
- `POST /key-requests/{id}/approve` `{workspaceId?, note?}` and
  `POST /key-requests/{id}/reject` `{reason}`. A public page request needs
  the workspace; the workspace must match the request's sandbox or live.
  Deciding twice: 409. Approving never makes a key.
- `GET /plans` and `PUT /plans/{audience}` `{monthlyPrice, perPaymentFee,
reason}`.
- `GET /requests?workspaceId=` (paged): the API request log. Console
  requests are logged with caller `operator`.
- `GET /actions` (paged): the operator's own action log.
- Every write records an `admin_actions` row in the same transaction
  (rule 47), through the existing functions in 0020, 0026, 0027 and 0029.
- Migration `0035_console.sql` (not applied to ase-dev; needs your yes):
  read-only security-definer functions `app.console_overview`,
  `app.console_workspaces`, `app.console_key_requests`,
  `app.console_api_requests` and `app.console_actions`. Each checks the
  caller is an operator first. Two indexes for the action log and the
  key request list.
- The Supabase token adapter now reads the `aal` claim.
- Contract additions in 4.10: `contactName` and `company` on key requests,
  `consoleApproveRequest`, `consoleKeyRequestsQuery`, `apiRequestsQuery`,
  and the response types.

## Decisions to check (architectural assumptions)

1. **Approving a key request never makes a key.** Same as unit 26: an
   owner or developer of the workspace makes it and sees it once, so the
   console never holds a secret. The alternative is the console making the
   key and emailing it, which means the console sees it.
2. **aal2 on every console request, not only at the start.** A token that
   drops to aal1 (for example after a refresh without the code) is refused
   at once with `fresh_sign_in_required`.
3. **401 versus 403.** Starting a session as a non-operator answers 403.
   Every later request without a live session answers 401, so the console
   app just signs the person out.
4. **"Today" is the Lagos day** for payments and Claude spend.
5. **Claude spend is shown in cents, rounded down** from micro-dollars, so
   amounts under one cent show as 0.
6. **"Payments today" counts payment requests created today**, whatever
   happened to them, not only settled ones.
7. **Signing out is not written to the action log.** Starting a session is
   (0029). Say if you want the end logged too.
8. **The older `/v1/admin` routes stay** until the console app moves over.
   They can be removed in the console app unit.
9. **The idle and 8-hour limits use the database clock**, not the API's.
10. **The request log filter by workspace** shows only requests made inside
    that workspace; operator and anonymous requests have none.

## Tests

- `packages/db/src/console.test.ts`: 5 tests (operators only, paging,
  filters, own actions only).
- `packages/application/src/console/console.test.ts`: 6 tests.
- `apps/api/src/v1/console.test.ts`: 9 tests against PGlite with signed
  aal1 and aal2 tokens.
- `packages/adapters/src/auth/supabase-token.test.ts`: the `aal` claim.

## Not done here

- The console app itself (screens, its own address and sign-in).
- Applying 0031 to 0035 to ase-dev.
