# Unit 16: The agent API, group 4.1 (part two)

The rest of ADR 0018, section 4.1 and the request log in section 5, on top
of migration 0030 (live on ase-dev since 16 Dec). `GET /v1/budget` and
`GET /v1/payees` were already built in unit 15's group, so this part is the
three limits that needed the new tables.

## What was built

- **Per-day key limit.** `POST /v1/intents` answers `422 key_limit_exceeded`
  with `details.window: "day"` when what the key asked for today, plus this
  payment, is above `limit_per_day_minor`. The per-payment refusal now says
  `window: "payment"`. Nothing is recorded for a refused payment, and a
  replay of an earlier Idempotency-Key is still answered first.
- **Which key asked.** Every new intent stores `api_key_id`, so the day's
  total is per key, not per agent.
- **Requests a minute.** A key with `limit_requests_per_minute` is counted in
  Postgres (`app.count_key_request`), one row per key and minute, so the
  count holds across every copy of the API. Above the limit the API answers
  `429 rate_limited` with `Retry-After`, the seconds to the next minute.
- **Request log.** Every `/v1` request writes one row to `api_requests`
  after it answers: the workspace, who asked (a key prefix, `person`,
  `operator` or `anonymous`), method, path without the query string, status,
  error code and duration. No bodies, query strings, IP addresses or amounts.
- **Pruning.** `db/ops/prune-request-log.sql` schedules
  `app.prune_request_log()` hourly on Supabase pg_cron (30 days of log, one
  hour of counters). Not applied yet: it changes ase-dev, so it waits for
  your yes.
- **Fix.** A db test of the prune function compared against today's date and
  started failing on 17 Dec. It now uses a fixed time.

## Assumptions to confirm

1. **What counts toward today.** Payments that are submitted, being judged,
   waiting for a person, or approved and onward. Blocked, rejected, expired
   and failed ones do not count.
2. **Dollars in the day's total.** A dollar payment counts at its locked
   quote, else its newest quote, else today's step-0 rate. With no usable
   rate, unquoted dollars are left out and a new dollar payment goes on to
   the engine, whose `fx_rate` check sends it to a person.
3. **Today means Lagos.** The day starts at midnight in Lagos (23:00 UTC),
   and Lagos has no summer time.
4. **The per-minute counter fails open.** If the counter cannot answer, the
   request goes on and the failure is logged. It protects the service, not
   money: the per-payment and per-day limits, the mandate and the approvals
   still judge every payment.
5. **Every agent route counts**, not only payments, and only keys with a
   per-minute limit are counted at all, so keys without one cost no write.
6. **The log write is awaited** before the answer goes back (one small
   insert per request), so a serverless function cannot end before it is
   written. A failed write is logged and never changes the answer.
7. **Failed sign-ins are logged as `anonymous`**, with no workspace.

## Checks

- domain 483, application 231 (12 files), adapters 88, contracts 48, db 484,
  api 137 (plus the real-Postgres file in CI).
- typecheck and lint clean; prettier clean on changed files.
