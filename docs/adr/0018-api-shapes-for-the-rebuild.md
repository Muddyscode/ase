# ADR 0018: API shapes for the rebuild

- Status: Accepted (2026-12-16). You took option (a) for all three
  questions in section 6: limits counted in Postgres, outbound webhooks
  built now, and one person in several workspaces.
- Builds on: ADR 0016 (product rules), ADR 0017 (data design), ADR 0015
  (the admin console), ADR 0014 (developer access)
- Nothing here is built yet. After you approve, each group below is built
  with tests, one pull request at a time.

## 1. Context

Migrations `0020` to `0029` are merged. ADR 0017 section 6 says this step
designs the API for the new tables. This ADR lists every endpoint the
rebuilt web app, the console and agents will call, who may call each one,
and what goes wrong. The contracts (zod schemas in `packages/contracts`)
are written from this list.

What stays as it is:

- One API, `apps/api` (Hono), on Vercel as today. Every route is under
  `/v1`, except `/health` and `/internal/worker`.
- JSON in and out. Money is a whole number of kobo or cents, sent as a
  string of digits (as today), never a decimal.
- Every write that moves money or creates something takes an
  `Idempotency-Key` header, as today. The same key with a different body
  answers `idempotency_key_reused`.
- Errors keep today's shape: `{ "error": { "code", "message" } }`, with
  the codes in `ERROR_CODES`.
- Every response to a signed-in request is `Cache-Control: no-store`.

## 2. Who is calling

| Caller        | How it proves who it is                                                                                        | Sees                                 |
| ------------- | -------------------------------------------------------------------------------------------------------------- | ------------------------------------ |
| Agent (key)   | `Authorization: Bearer <key>`. Checked against `api_keys` by prefix and hash. Revoked keys fail.               | Its own workspace, within its scopes |
| Agent (MCP)   | OAuth token from the consent screen (rule 43). Maps to the scopes `payments:create` and `receipts:read`.       | The same as a key with those scopes  |
| Person        | `Authorization: Bearer <Supabase access token>`, plus a workspace (see Q3).                                    | What their role allows (rule 5)      |
| Operator      | A person token at `aal2`, an `operators` row, and an open `operator_sessions` row named in `X-Console-Session` | The console only                     |
| Supabase Cron | A shared secret header, as `/internal/worker` uses today                                                       | The scheduled jobs only              |

Every failed sign-in answers the same `401 unauthorized`, whatever the
reason. Anyone who is not an operator gets `404 not_found` from every
console route (rule 48), never `403`.

## 3. Roles on each endpoint

The table in rule 5 is checked in `packages/application`, before any
database write. The database triggers from `0021` and `0023` check the
rules that must never break a second time. Short names below:

- **O** owner, **A** approver, **P** payer, **F** finance viewer,
  **D** developer, **any** every member.

## 4. Endpoints

### 4.1 Agent API (keys and MCP)

| Method and path               | Scope             | What it does                                                                                      |
| ----------------------------- | ----------------- | ------------------------------------------------------------------------------------------------- |
| `POST /v1/intents`            | `payments:create` | Asks to pay. Same body as today. Answers the decision: approved, blocked, or waiting for a person |
| `GET /v1/intents/{id}`        | `payments:create` | The intent and where it is                                                                        |
| `GET /v1/receipts/{intentId}` | `receipts:read`   | The signed receipt                                                                                |
| `GET /v1/budget`              | `payments:create` | What the mandate has left today and this month                                                    |
| `GET /v1/payees`              | `payments:create` | Payees the agent may pay. Adding payees is never a key scope (rule 41)                            |
| `GET /v1/webhook-endpoints`   | `webhooks:manage` | See Q2                                                                                            |
| `POST /v1/webhook-endpoints`  | `webhooks:manage` | See Q2                                                                                            |

Key limits (rule 41), checked before the decision engine:

- **Per payment:** an intent above `limit_per_payment_minor` answers
  `422 key_limit_exceeded`. It never reaches the engine.
- **Per day:** intents the key asked for today (Lagos day) are summed,
  approved or waiting. Above `limit_per_day_minor` answers
  `422 key_limit_exceeded`.
- **Requests a minute:** above `limit_requests_per_minute` answers
  `429 rate_limited` with a `Retry-After` header. See Q1 for where the
  count is kept.
- A key's limits only make things stricter. The mandate and the ladder
  still apply on top.

While the workspace is paused (rules 20 to 22, D3 a), `POST /v1/intents`
still answers `201`, but an intent the agent could have paid alone comes
back `waiting` with `reason: "paused"`. Nothing is refused, nothing is
lost (rule 21).

### 4.2 The person's workspace

| Method and path                 | Who  | What it does                                                                              |
| ------------------------------- | ---- | ----------------------------------------------------------------------------------------- |
| `GET /v1/me`                    | any  | The person, their workspaces, role and limit in each                                      |
| `GET /v1/workspace`             | any  | Name, audience, sandbox or live, plan, pause state                                        |
| `PATCH /v1/workspace`           | O    | Name. Audience only while no live payment has settled (rule 3)                            |
| `POST /v1/workspace/onboarding` | O    | The answers from screens 39 to 45. Sets `audience` and `onboarded_at`                     |
| `POST /v1/workspace/pause`      | O    | Body `{ "for": "1h" \| "until_morning" \| "until_resumed" }`. Writes a `pause_events` row |
| `POST /v1/workspace/resume`     | O    | Ends a pause                                                                              |
| `GET /v1/activity`              | O, F | The activity log, newest first, 50 a page, `?before=<seq>`                                |

### 4.3 People and invitations

| Method and path               | Who                         | What it does                                                      |
| ----------------------------- | --------------------------- | ----------------------------------------------------------------- |
| `GET /v1/members`             | any                         | Names, roles, limits. Emails only for owners                      |
| `PATCH /v1/members/{userId}`  | O                           | Role and approval limit. The last owner can't be changed (rule 6) |
| `DELETE /v1/members/{userId}` | O                           | Removes a member. The last owner can't be removed                 |
| `GET /v1/invitations`         | O                           | Open invitations                                                  |
| `POST /v1/invitations`        | O                           | Email, role, limit. Sends the email. Answers without the token    |
| `DELETE /v1/invitations/{id}` | O                           | Revokes it                                                        |
| `POST /v1/invitations/accept` | signed in, not yet a member | Body `{ "token" }`. Calls `app.accept_invitation`                 |

An expired, revoked, used or wrong token answers the same
`410 invitation_invalid`, so the answer never says which.

### 4.4 Rules: ladder and mandates

| Method and path         | Who        | What it does                                                           |
| ----------------------- | ---------- | ---------------------------------------------------------------------- |
| `GET /v1/ladder`        | any        | The newest ladder                                                      |
| `PUT /v1/ladder`        | O          | Writes a new version. Mandates stay stricter than the ladder (rule 12) |
| `GET /v1/mandates`      | O, A, P, F | Mandates and their versions                                            |
| `PUT /v1/mandates/{id}` | O          | A new mandate version, including `allow_night`                         |

### 4.5 Payments and approvals

| Method and path                                              | Who        | What it does                                                                             |
| ------------------------------------------------------------ | ---------- | ---------------------------------------------------------------------------------------- |
| `GET /v1/payments`                                           | O, A, P, F | Every intent, newest first, filters for state, payee, currency (unit 38) and date        |
| `GET /v1/payments/summary`                                   | O, A, P, F | Unit 38: paid this week or month, and what waits, moves or is stuck now, by currency     |
| `GET /v1/payments/{id}`                                      | O, A, P, F | One intent with its approvals, decision and receipt                                      |
| `POST /v1/payments`                                          | O, P       | A person prepares a payment on the desk (D1 a). Goes through the same engine as an agent |
| `GET /v1/approvals`                                          | O, A       | The inbox: payments waiting for this person, with the step they would take               |
| `POST /v1/approvals/{intentId}`                              | O, A       | Body `{ "answer": "approve" \| "decline", "reason"? }`. See below                        |
| `GET /v1/receipts/{intentId}/verify`                         | O, A, P, F | Checks the receipt's signature                                                           |
| `GET /v1/payees`, `POST /v1/payees`, `PATCH /v1/payees/{id}` | O, P       | Payees. A bank detail change starts the hold from the ladder (rule 13)                   |

An approval:

- Is refused with `403 forbidden` if the person prepared the payment
  (rule 7), or the amount is above their limit.
- Above ₦5,000,000 the API reads the newest sign-in time from the token's
  `amr` claim. Older than 15 minutes answers `401 fresh_sign_in_required`
  and the app asks the person to sign in again (rule 18). The time is
  saved on the approval row as proof.
- The long press (rule 16) and the read-back (rule 17) happen in the web
  app. The API does not trust the app for them: the limits and the fresh
  sign-in are still checked here.

### 4.6 Uploads

| Method and path                  | Who       | What it does                                                                                |
| -------------------------------- | --------- | ------------------------------------------------------------------------------------------- |
| `POST /v1/documents`             | O, A, P   | Kind, file name, size, type, sha256. Answers a one-time upload address for Supabase Storage |
| `POST /v1/documents/{id}/done`   | O, A, P   | Marks the upload done and queues the read (rule 28, inside the $10 cap)                     |
| `GET /v1/documents`              | any but D | The list, with what was read as a suggestion (rule 27)                                      |
| `POST /v1/documents/{id}/review` | O, A, P   | A person accepts or changes the suggestion                                                  |

The file itself goes straight from the browser to Supabase Storage, never
through Vercel, so a 10 MB file costs no Vercel time.

### 4.7 Notices

| Method and path                    | Who | What it does                          |
| ---------------------------------- | --- | ------------------------------------- |
| `GET /v1/notifications`            | any | Newest first, unread count            |
| `POST /v1/notifications/read`      | any | Body `{ "ids" }` or `{ "all": true }` |
| `GET /v1/notification-preferences` | any | The four switches                     |
| `PUT /v1/notification-preferences` | any | Changes them                          |

### 4.8 Plan and invoices

| Method and path         | Who  | What it does                                   |
| ----------------------- | ---- | ---------------------------------------------- |
| `GET /v1/plan`          | O, F | The plan for this workspace's audience         |
| `GET /v1/invoices`      | O, F | Monthly invoices. Sandbox workspaces have none |
| `GET /v1/invoices/{id}` | O, F | One invoice with its payment count             |

There is no "pay invoice" endpoint until Bachs is checked (rule 38).

### 4.9 Developers

| Method and path                | Who  | What it does                                                                     |
| ------------------------------ | ---- | -------------------------------------------------------------------------------- |
| `GET /v1/keys`                 | O, D | Keys by prefix, scopes, limits, last used. Never the key                         |
| `POST /v1/key-requests`        | O, D | Asks for a key (source `app`). You approve it in the console (rule 39)           |
| `GET /v1/key-requests`         | O, D | This workspace's requests and their status                                       |
| `POST /v1/keys/{id}/rotate`    | O    | A new key with the same scopes; the old one works until revoked (rule 42)        |
| `POST /v1/keys/{id}/revoke`    | O    | Revokes it now                                                                   |
| `POST /v1/public/key-requests` | none | The public Developers page form (source `public_page`). Rate limited per address |

A new key is shown once, in the answer that makes it (the console's
approve, or rotate). After that only its prefix comes back.

A developer only sees sandbox keys (rule 5).

### 4.10 Console (operators only)

Under `/v1/console`. Every call needs the console session header. Every
write records an `admin_actions` row in the same transaction (rule 47).

| Method and path                                                 | What it does                                                   |
| --------------------------------------------------------------- | -------------------------------------------------------------- |
| `POST /v1/console/sessions`                                     | Starts a session (token must be `aal2`)                        |
| `POST /v1/console/sessions/current/end`                         | Signs out                                                      |
| `GET /v1/console/overview`                                      | Workspaces, payments today, waiting key requests, Claude spend |
| `GET /v1/console/workspaces`, `GET /v1/console/workspaces/{id}` | Every workspace, read only                                     |
| `POST /v1/console/workspaces/{id}/audience`                     | Changes audience after a live payment (ADR 0017, 0020)         |
| `GET /v1/console/key-requests`                                  | All requests, with their source (rule 40)                      |
| `POST /v1/console/key-requests/{id}/approve`                    | Makes the key, answers it once                                 |
| `POST /v1/console/key-requests/{id}/reject`                     | Rejects with a reason                                          |
| `GET /v1/console/plans`, `PUT /v1/console/plans/{audience}`     | Prices (rule 33)                                               |
| `GET /v1/console/requests`                                      | The API request log, see section 5                             |
| `GET /v1/console/actions`                                       | Your own action log                                            |

Each call moves `last_seen_at`. A session past 8 hours or 30 minutes idle
answers `401 unauthorized` and the console signs out (rule 46).

### 4.11 Scheduled work (Supabase Cron)

Supabase Cron already calls `POST /internal/worker/tick` (ADR 0014). The
daily summary and monthly invoices run inside the database, so they need
no API route. Reading uploads with Claude runs in the worker tick.

## 5. What the console's request log shows

You asked for API requests in your console. ADR 0016 rule 49 says no
analytics. So the log keeps only what an operator needs to help a
customer, for 30 days: time, workspace, key prefix or "person", method,
path (no query string), status, error code and duration. No bodies, no
IP addresses, no amounts. This needs one new table, `api_requests`, in a
new migration (`0030`), written by the API after it answers.

## 6. Questions for you

- **Q1. Where "requests a minute" is counted.** Vercel's free plan runs
  many short-lived copies of the API, so a count kept in memory is wrong.
  - (a) A small counter table in Postgres, one row per key and minute,
    updated in one statement per request. Free, and correct across
    copies. Costs about one extra database write per agent request.
    **My pick.**
  - (b) A paid key-value store. Faster, but a new service and a bill.
  - (c) Count in memory per copy. Free, but the limit can be passed by as
    many times as there are copies.
- **Q2. Webhooks to agents.** The developer role "manages webhooks"
  (rule 5) and keys have that scope (rule 41), but nothing sends webhooks
  yet.
  - (a) Build them in this rebuild: a table for endpoints, a table for
    deliveries, signed with the endpoint's secret, sent by the worker on
    Supabase Cron with retries. Two new migrations. **My pick.**
  - (b) Keep the scope and the screens, but answer `501` until a later
    unit.
- **Q3. People in more than one workspace.** Today a person's workspace
  comes from their one member row, and a second membership is "not
  supported yet". A founder with a household, or a payer for two
  businesses, needs more than one.
  - (a) Support it now: every person request names the workspace in an
    `X-Workspace` header, the API checks the membership, and the app gets
    a workspace switcher. **My pick**, because invitations make it common
    and it is cheaper now than after launch.
  - (b) Keep one workspace per person. An invitation to someone already
    in another workspace is refused with a clear message.

## 7. What I assumed (please correct any)

1. **Who did it.** For the activity log, the API sets `app.actor_user_id`
   in the same transaction as the write, next to `app.workspace_id`
   (as `0029` reads it). An agent's write sets nothing, so the log says
   `agent`.
2. **Pause and the desk.** D3 (a) pauses the whole workspace, and rule 23
   says people can still prepare and approve. So a payment a person
   prepares on the desk still flows while paused, and still needs a
   person by the ladder. Only the agent's own payments wait. The engine
   tells them apart by `prepared_by`.
3. **Roles in the contracts.** `memberRole` grows from two roles to five.
   The old `/v1/member` and `/v1/admin` routes stay until the new web app
   and console replace them, then they are removed in one pull request.
4. **The live database.** ase-api deploys to production on every merge,
   and ase-dev is still at `0019`. Until you say yes to applying
   `0020` to `0029`, new routes answer `503 unavailable` with "This
   feature needs a database update", instead of failing. Old routes keep
   working.
5. **Emails for notices and invitations.** Supabase's built-in mailer is
   for sign-in emails. Before anything else sends, I will check a free
   sending option and bring it to you. Until then invitations show a
   link the owner copies, and notices are in the app only.
6. **Lists.** Every list is newest first, 50 a page, with a `before`
   cursor. No page numbers.
7. **MCP consent screen** (rule 43) uses the existing `apps/mcp` OAuth.
   Its scopes are the two in section 2. It is built in the web app step.

## 8. Order of work after you approve

1. Contracts for every group, with tests (`packages/contracts`).
2. Auth: keys with scopes and limits, the workspace header, operators.
3. One pull request per group in section 4, application code first,
   then the route, each with tests against PGlite.
4. `0030` (request log, and the counter if Q1 a), then webhooks if Q2 a.

Each pull request is merged when its checks pass, as you asked. Nothing
is applied to ase-dev without your yes.
