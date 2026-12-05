# Unit 5: The first endpoint an agent can call

## What was built

- **`POST /v1/intents` (ADR 0006).** An agent with a key asks to spend: a
  card payment to a merchant, or a transfer or bill to a payee an owner
  saved. One endpoint, three rails. The answer is always a recorded intent
  with a status (`approved`, `awaiting_approval` or `blocked`) and every
  hard-rule check in plain English, including the ones that passed.
- **`GET /v1/intents/:id`.** An agent reads back its own intents, and only
  its own: another agent's, another workspace's, and a made-up id all look
  the same (404).
- **Idempotency.** Every request carries an `Idempotency-Key`. The same key
  and body again returns the stored answer, byte for byte, with
  `Idempotent-Replayed: true`. The same key with a different body is 422.
  Twenty identical requests at once make one intent, on real Postgres too.
- **No overspending under a race.** The agent's row is locked for the
  length of the decision, so two requests cannot both see "room in the
  budget". Ten $90 requests at once against a $400 budget approve exactly
  four.
- **The API logs in as `ase_app`,** which cannot bypass row-level security
  and can change only status-type columns. Keys are stored as SHA-256
  hashes and compared in constant time; an unknown key costs the same work
  as a real one.
- **Clean layers held.** Contracts (Zod) at the edge, use cases in
  `application`, Postgres in `adapters`, wiring only in `apps/api`.
- **`pnpm dev:seed`** makes a demo "Keep our infrastructure paid" agent
  ($400 a month, approval above $100, cards for Vercel, OpenAI and
  Anthropic) and prints its key once. It refuses any database but a local
  one or ase-dev.
- **Migration 0009** applied to ase-dev: the agent lookup, blocked intents
  without a mandate, a record for payee ids the agent cannot see, and the
  `ase_app` login.
- **Illustrations replace photographs** in the design direction (blueprint);
  the landing page swap is in Unit 12.
- Tests: 663 across the repo (domain 324, db 180, config 42, api 40 of
  which 3 run only on real Postgres, contracts 34, application 23, web 18,
  adapters 2).

## What went wrong, and what it taught

1. **The database refused a request the API should have stopped.** A
   transfer naming another business's payee hit the cross-workspace foreign
   key: a 500 instead of "recorded and blocked". The review then found two
   more of the same shape (a card in naira, a NUL character). **Lesson: the
   database is the second wall, not the first. Check at the front door and
   answer 400 in words; let the database catch only what slips through.**
2. **The fake database and the real one disagree.** PGlite stored the rule
   checks correctly; real Postgres, through postgres.js, encoded them twice
   and refused every decision. Only the real-Postgres race test caught it.
   **Lesson: test the riskiest paths on the real thing, at least in CI.**
3. **A race test must be seen to fail.** With the row lock removed, ten
   $90 payments all passed a $400 budget: $900. With it, four. **Lesson: a
   concurrency test that never failed may not be racing at all.**
4. **The slowest part was geography, not code.** See the numbers.

## Numbers

Measured with `pnpm --filter @ase/api bench`: 300 sequential requests,
in-process, against Postgres 16 on the cloud machine, logged in as ase_app.

| What                                                 | Result                  |
| ---------------------------------------------------- | ----------------------- |
| Hard-rule engine alone, p95                          | 3.3 microseconds        |
| Database round trips per decision                    | 13                      |
| Whole decision, local database, p95                  | 15.5 ms                 |
| Same, with 1 ms added per round trip (same region)   | 36 ms                   |
| Same, with 75 ms per round trip (US East to Ireland) | 1,010 ms                |
| Budget sum over 100,000 past intents                 | 2.3 ms (existing index) |
| Requests in the last hour, same history              | 0.2 ms (existing index) |

Targets: under 50 ms for the hard rules, under 800 ms p95 for a decision.

The engine and the queries are far inside their targets, so they were left
alone. The one change the numbers justified: Vercel ran the API in its
default region, iad1 (US East), while ase-dev lives in eu-west-1 (Ireland).
Thirteen transatlantic round trips would put p95 near a second.
`apps/api/vercel.json` now pins the API to dub1 (Dublin), beside the
database. Cutting round trips was not justified: in the same region there
is about 20 times headroom.

Watch item: the budget sum uses the workspace inbox index and filters by
agent, so it grows with the workspace's monthly volume. At 3,130 rows it
takes 2.3 ms; revisit if a workspace passes about 100,000 intents a month.

## One line to post

An AI agent can now ask to spend, and gets a yes, a no or a "wait for a
human", with every reason written out, and asking twice never pays twice.
