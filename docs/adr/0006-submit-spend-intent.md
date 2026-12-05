# ADR 0006: SubmitSpendIntent and the first REST endpoint (Unit 5)

- Status: Accepted (2026-12-05). Approved as proposed, including A1 to A15.
- Date: 2026-12-05
- Unit: 5 (`SubmitSpendIntent` and REST endpoint)
- Deciders: Muddyscode (final say), Claude (proposal)

## 1. Context

Units 1 to 4 built the parts: money, the ledger, the mandate rules, payees,
three rails and a database that enforces it all a second time. Nothing
outside can talk to them yet. Unit 5 opens the first door: an agent sends
"I want to spend X, on this rail, to this merchant or payee, for this task
and reason", and gets back a decision it can act on.

Blueprint: section 3 (lifecycle, rules), section 4 (data flow steps 1 and 2),
section 5 (`POST /v1/intents`, errors, caching, performance). Done when the
same `Idempotency-Key` sent twice returns the same intent.

This one endpoint serves all three rails. A founder's agent paying Vercel or
OpenAI in dollars (card), an ops agent paying a rider (transfer) and an
agent topping up a prepaid meter (bill) all call `POST /v1/intents`; only
the `rail` and the payee field differ.

## 2. Decision

### 2.1 What Unit 5 builds

| Layer         | New                                                                                                                                                   |
| ------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------- |
| `domain`      | `intent/`: the spend-intent statuses and allowed moves (the lifecycle), and how a hard-rule outcome maps to a status                                  |
| `application` | Use cases `AuthenticateAgent`, `SubmitSpendIntent`, `GetSpendIntent`. Ports `AgentDirectory`, `IntentStore` (one transaction per workspace), `Clock`  |
| `adapters`    | Postgres implementations of those ports, written against a small `Sql` interface so the same code runs on postgres.js (production) and PGlite (tests) |
| `contracts`   | Zod schemas: the request, the intent response, the error shape                                                                                        |
| `apps/api`    | `POST /v1/intents`, `GET /v1/intents/:id`, agent key auth, error mapping, wiring                                                                      |
| `db`          | Migration 0009 (2.6), and its test-support exported for `apps/api` integration tests                                                                  |

Not in Unit 5: the intent check by Claude (Unit 6), anomaly checks, FX
quotes (Unit 7), funding, holds and paying (Unit 8), approve and reject
endpoints, `GET /v1/budget`, the MCP server (Unit 11), creating agents
through the API.

### 2.2 The request

```http
POST /v1/intents
Authorization: Bearer ase_sk_<prefix>_<secret>
Idempotency-Key: <1 to 255 printable characters>
Content-Type: application/json

{
  "rail": "card",
  "amount": { "minor": "2000", "currency": "USD" },
  "merchant": "vercel.com",
  "task": "Keep the production deploy running",
  "reason": "Vercel Pro renewal for December"
}
```

- Transfers and bills send `"payeeId": "<uuid>"` instead of `merchant`. Never
  bank details: an agent can only name a payee an owner already saved.
- **Amounts are strings of minor units** (`"2000"` is $20.00). JSON numbers
  lose precision above 2^53, and money must never pass through a float. At
  most 18 digits, positive, no leading zeros.
- Unknown fields are refused, not ignored, so a typo like `"ammount"` fails
  loudly instead of being silently dropped.
- Body at most 16 KB. `task` and `reason` 1 to 1,000 characters, as in the
  database.

### 2.3 The response

`201 Created` for a new intent, whatever the decision:

```json
{
  "id": "6f1c...",
  "status": "approved",
  "rail": "card",
  "amount": { "minor": "2000", "currency": "USD" },
  "merchant": "vercel.com",
  "decision": {
    "outcome": "approve",
    "checks": [
      { "rule": "agent_active", "outcome": "pass", "code": null, "message": "Agent is active." }
    ]
  },
  "createdAt": "2026-12-05T10:41:07.120Z"
}
```

- **A block is not an error.** The request worked; the answer is no. The
  agent reads `status: "blocked"` and every check's reason. HTTP errors are
  kept for requests that could not be judged at all.
- **Status after Unit 5:** the hard rules decide alone, so an intent ends in
  `blocked`, `awaiting_approval` (review) or `approved`. Nothing reads
  `approved` until Unit 8 moves money, and by then Unit 6's intent check sits
  before it.
- `GET /v1/intents/:id` returns the same shape. An agent sees only its own
  intents; anything else is `404`, never `403`, so ids from other agents or
  workspaces reveal nothing.

### 2.4 Idempotency

- The key is required on `POST /v1/intents`. Missing: `400 idempotency_key_required`.
- The API hashes the validated body (canonical JSON, keys sorted, SHA-256)
  into `request_hash`.
- **Same agent, same key, same body:** the stored intent comes back with its
  original status code and body, plus the header `Idempotent-Replayed: true`.
  Nothing is evaluated again; the first answer stands.
- **Same key, different body:** `422 idempotency_key_reused`. That is a bug
  in the caller, and guessing which body they meant could pay the wrong
  person.
- **Two identical requests at the same moment:** both lock the agent's row
  (2.5), so the second waits, then finds the first and replays it. No
  duplicate, no unique-violation error. Tested with real concurrency.
- Keys are per agent, kept forever (the unique index already exists).

### 2.5 One transaction, in this order

1. **Authenticate** (outside the transaction): split the key into prefix and
   secret, look up the agent by prefix through `app.authenticate_agent`
   (2.6), and compare SHA-256 of the whole key with the stored hash in
   constant time. Unknown prefix, wrong secret: both `401 unauthorized`, same
   message, same timing as far as we can make it.
2. Begin; `set local app.workspace_id` to the agent's workspace.
3. **Lock the agent row** (`select ... for update`). All of one agent's
   requests now run one after another, so two requests cannot both spend
   the last of the budget, and the idempotency check below cannot race.
4. **Idempotency lookup** by (agent, key). Found: replay or 422 (2.4).
5. **Load the mandate in force:** the highest version whose `active_from`
   has passed (migration 0007 makes this one answer). If it is revoked, or
   none has started, the policy blocks with `mandate_inactive`.
6. **Load the payee** for transfers and bills. RLS hides other workspaces'
   payees, so a foreign payee id reads as "no such payee" and is blocked
   with `payee_not_allowed`.
7. **Usage:**
   - `requestsInLastHour`: this agent's intents in the last 60 minutes,
     blocked ones included (ADR 0003, A4).
   - `periodSpent`: the sum of this agent's intents in the mandate's currency
     and current Lagos period whose status means money is committed:
     `approved`, `funding`, `card_issued`, `sending`, `confirming`,
     `needs_attention`, `settled`. One indexed query; no running-total table
     until the Optimizer shows we need one (ADR 0005, 2.7).
8. **Evaluate** the hard rules (pure domain).
9. **Write** the intent (`submitted`, then `evaluating`, then its final
   status, so the database's lifecycle guard checks every move), and one
   `decisions` row with every check, `decided_by = 'engine'`.
10. Commit, respond.

### 2.6 Migration 0009

- **`app.authenticate_agent(prefix)`**, security definer, executable by
  `ase_app` only. Returns the agent's id, workspace, key hash and status for
  one prefix. It is the only query that runs before the workspace is known;
  without it RLS (correctly) shows the API nothing.
- **`spend_intents.mandate_id` becomes nullable**, with a check that only a
  `blocked` intent may have none. An agent with no mandate at all still gets
  a recorded, blocked intent, so every request leaves a trace (MVP goal 2).
  This keeps your rule: no active mandate, no spending.
- **`ase_app` can log in** (`LOGIN`, no password in the migration). You set
  its password once in the Supabase SQL editor; I never see it (2.7).

### 2.7 How the API connects

- The API logs in **as `ase_app` itself**, through the Supabase transaction
  pooler, with a new variable `APP_DATABASE_URL`. That role cannot bypass
  RLS, so even if the API's credentials leak, or our code forgets
  `workspace_id`, one workspace is the most anyone can reach.
- `DATABASE_URL` (the owner, `postgres`) stays for migrations only, on your
  machine.
- postgres.js with `prepare: false`, which the transaction pooler requires,
  and `max: 1` per serverless instance.

### 2.8 Errors

Always `{ "error": { "code", "message", "details" } }`.

| Status | Code                       | When                                                                       |
| ------ | -------------------------- | -------------------------------------------------------------------------- |
| 400    | `validation_failed`        | The body does not match the schema; `details` names each field             |
| 400    | `idempotency_key_required` | No `Idempotency-Key`                                                       |
| 401    | `unauthorized`             | Missing, malformed, unknown or wrong key                                   |
| 404    | `not_found`                | `GET` of an intent this agent does not own                                 |
| 413    | `payload_too_large`        | Body over 16 KB                                                            |
| 415    | `unsupported_media_type`   | Not `application/json`                                                     |
| 422    | `idempotency_key_reused`   | Same key, different body                                                   |
| 500    | `internal`                 | Anything else. Logged with a request id; the message says nothing internal |

### 2.9 Tests

- `domain`: the lifecycle, table-driven, and a test in `apps/api` that the
  domain's moves equal the database's `app.intent_transitions` exactly
  (ADR 0005, A7).
- `application`: the use case with in-memory fakes: every rail, every
  outcome, replay, key reuse, no mandate, foreign payee.
- `apps/api` integration on PGlite with all migrations, logged in as
  `ase_app`: the real HTTP routes, the real SQL, RLS on.
  - **The done-when test:** the same key twice returns the same intent, one
    row in the database.
  - 20 identical requests at once produce one intent.
  - Budget race: two requests that each fit the budget but not together;
    exactly one is approved.
  - An agent from workspace B cannot read or reference workspace A.
- CI runs it all; the `migrations` job also applies 0009 to real Postgres 17.

### 2.10 Trying it yourself

- A script, `pnpm dev:seed`, run against ase-dev with the owner URL, creates
  a demo workspace with one agent and its first mandate: "Keep our
  infrastructure paid", $400 a month, ask above $100, cards to `vercel.com`,
  `openai.com` and `anthropic.com`. It prints the agent's key once; only its
  hash is stored.
- Then you run the API locally and send a request with `curl` in cmd. The
  report will give the exact commands.

## 3. Also decided now: illustrations replace photographs

You decided on 2026-12-05: no more photographs. The site uses illustrations
in the spirit of Stripe's: mostly SVG, animated, with micro-interactions.

- **Proposed rules** for the blueprint's Design language section:
  - SVG first; drawn in the existing palette; vermilion still only at the
    decision moment.
  - **Round things move.** A globe turns slowly and comes to rest on a point
    (Lagos), then draws the path a payment takes; a ring rotates while
    waiting and closes on a decision.
  - Micro-interactions answer the visitor: hover, focus and scroll reveal
    the next step of the story, never decoration for its own sake.
  - Everything respects "reduce motion": with it on, each illustration shows
    its final, still frame.
  - Lightweight: inline SVG and CSS or small JS, no video files, no heavy
    animation library unless a measurement justifies it.
- **`docs/photo-brief.md`** is marked retired, kept for history.
- **When:** I update the blueprint now (docs only). The photographs come off
  the site and the illustrations go in during Unit 12 (dashboard and
  landing), when the landing page is built properly; the site is not public
  until then. If you want the swap sooner, it can be its own small unit
  between two others.

## 4. Assumptions (please approve or change each)

- **A1. One endpoint for all three rails** (2.2), with the payee field
  chosen by rail.
- **A2. Amounts on the wire are strings of minor units** with the currency
  stated, and the rail's currency rule (cards USD, transfers and bills NGN)
  is still judged by hard rule 3, so a mismatch is a recorded block, not a 400.
- **A3. A block is a `201` with `status: "blocked"`, not an HTTP error**
  (2.3).
- **A4. Until Unit 6, the hard rules decide alone** and "approve" means
  `approved`. No money can move before Unit 8.
- **A5. Idempotency keys never expire**, and a reused key with a different
  body is refused with `422` (2.4).
- **A6. Per-agent serialisation by locking the agent row** (2.5, step 3). It
  makes one agent's requests queue behind each other. At the volumes we
  expect per agent that costs nothing; the Optimizer will measure it.
- **A7. Period spend is summed from intents in committed statuses**, across
  all of the agent's mandate versions in the current period, not from
  ledger holds, because Unit 5 writes no holds yet. When Unit 8 writes
  holds, the sum moves to them. `awaiting_approval` does not count; the
  budget is checked again on approval (later unit).
- **A8. Insufficient wallet funds is not checked in Unit 5.** It belongs to
  funding (Unit 8), when money is actually reserved.
- **A9. Migration 0009** (2.6): the agent lookup function, `mandate_id`
  nullable for blocked intents only, `ase_app` allowed to log in.
- **A10. The API logs in as `ase_app`** with its own password, which you set
  in the Supabase SQL editor and put in `.env` and in Vercel as
  `APP_DATABASE_URL` (2.7). I will give you the exact steps; the password
  never passes through this chat.
- **A11. Agent key format** `ase_sk_<12-character prefix>_<32-character
secret>`, letters and digits only; prefix stored, SHA-256 of the whole key
  stored, the key shown once. "sk" for secret key; there is no live/test
  split because there is only sandbox money.
- **A12. No new dependencies.** postgres.js moves from `db` to `adapters`;
  Zod, Hono and PGlite are already in the repo.
- **A13. No rate limiting per IP in Unit 5.** Velocity per mandate is
  enforced by rule 6; a global limit comes with deployment hardening.
- **A14. The dev seed script** (2.10) writes to ase-dev with the owner URL,
  like `pnpm db:migrate`, and is never run in CI or production.
- **A15. Illustrations replace photographs** (section 3), with the swap in
  Unit 12.

## 5. Consequences

- An agent can ask, and get a clear, explained yes, no or wait, for any of
  the three rails.
- A replayed request can never create a second intent, which is the
  foundation for never paying twice in Unit 8.
- The API's database login cannot see across workspaces, by construction.
- Unit 6 slots the Claude check in at step 8 without changing the endpoint.

## 6. Changes found while building (Engineer phase, 2026-12-05)

Recorded for the owner's approval; neither changes the endpoint's contract.

1. **`spend_intents.unknown_payee_id`** (migration 0009). A transfer or bill
   naming another workspace's payee, or one that never existed, hit the
   cross-workspace foreign key and returned 500 instead of being recorded
   and blocked (section 2.5). The id the agent named is now kept in
   `unknown_payee_id`, which has no foreign key and is allowed only on
   blocked intents (`spend_intents_unknown_payee_only_blocked`). The
   response echoes the id as `payeeId`. RLS still makes "another
   workspace's" and "does not exist" look identical, so nothing leaks.
2. **Decision checks are bound as text and cast in SQL**
   (`$4::text::jsonb`). postgres.js serialises a string bound to a jsonb
   parameter a second time; PGlite does not. Only the real-Postgres race
   test caught it.

0009 was applied to ase-dev on 2026-12-05 with this change included; it had
not been applied anywhere before, so no applied migration was edited.

## 7. Reviewer findings (2026-12-05)

Found by sending hostile inputs to the running endpoint and reading every
query. Fixed in `5b4a49e`, each with a test.

| Severity | Finding                                                               | Fix                                                                    |
| -------- | --------------------------------------------------------------------- | ---------------------------------------------------------------------- |
| High     | A card in naira, or a transfer or bill in dollars, returned 500       | The contract binds currency to rail: 400 `validation_failed`           |
| High     | A NUL character in `task` or `reason` returned 500                    | Control characters and lone surrogates refused: 400                    |
| Medium   | `" WWW.Vercel.COM "` was approved and stored as written               | The normalised merchant (`vercel.com`) is stored, as the card will be  |
| Medium   | No lock or statement timeout: a held agent row hung the request       | `lock_timeout` 3 s, `statement_timeout` 5 s; 503 with `Retry-After: 1` |
| Low      | `bearer` in lower case was refused                                    | Scheme is case-insensitive (RFC 9110)                                  |
| Low      | A replay held the same values with check details in another key order | Details are written in sorted key order; replays are byte-identical    |

Checked and found sound: ase_app can update only status-type columns (never
`api_key_hash`); every query is parameterised; RLS scopes every read to one
workspace; an unknown key prefix does the same hashing work as a known one;
amounts never pass through a float; a 16 KB limit holds for streamed bodies.

Left as is, on purpose: the 500 handler logs the Postgres error, which can
include the task text the agent wrote (no keys or bank details ever reach
the database); the two test files each have a small `makeAgent` helper.
