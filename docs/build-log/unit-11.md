# Unit 11: An agent that can pay, through MCP

## What was built

- **The Àṣẹ MCP server** (`apps/mcp`, ADR 0012). Claude Desktop starts it
  as one file, `dist/ase-mcp.js`, and talks to it over stdio. It offers six
  tools:
  - `check_budget`: the mandate, what is committed, what waits for a
    person, what is left;
  - `list_payees`: only payees this agent's mandate allows, last 4 digits
    only, and whether each is still cooling off;
  - `request_spend`: asks to spend; waits up to 8 seconds for the decision
    and, for a card, the card;
  - `get_intent_status`: where a request is, in words;
  - `pay_checkout`: pays a merchant's order with the intent's card;
  - `get_receipt`: the signed receipt, checked by the MCP server itself
    (hashes and Ed25519 signatures) before the agent sees it.
- **The card never reaches the model.** `pay_checkout` sends only an
  intent id and an order number. Àṣẹ asks the issuer for the card, posts it
  to the merchant's registered checkout, and answers "paid" or "declined".
  The agent sees the last 4 digits, never the number.
- **Three new API routes for agents:** `GET /v1/budget`,
  `GET /v1/payees`, `POST /v1/intents/:id/checkout`. `GET /v1/intents/:id`
  now includes the card (last 4, merchant, limit, expiry).
- **`pnpm demo`:** the API, the worker and a mock Vercel in one process,
  with cards and bills on mocks (bank transfers use the Monnify sandbox
  when its keys are in `.env`). The mock issuer's authorisation and capture go through
  the real signed webhook routes.
- **`pnpm approve <intentId>`:** a person approves a held payment. It is
  built on an `ApproveIntent` use case the dashboard will reuse in Unit 12. Approval re-checks everything that could have changed since the
  hold: who is approving, the budget, the exchange rate, and the mandate.
- **Retries are safe.** The agent names each purchase (`requestRef`); a
  retry with the same name is the same request, never a second one. A
  second `pay_checkout` sends nothing.

## What went wrong, and what it taught

1. **Approving an old judgement.** The review found that approval checked
   the budget again but not the mandate. If an owner held a payment, then
   tightened the mandate, approving would have passed the payment under
   the old rules. Each mandate version is its own row, so approval now
   refuses when the intent's mandate is no longer the one in force.
   **Lesson: a person approving is approving what they were shown. If the
   rules changed underneath, ask again.**
2. **The gap between "check" and "lock".** Checkout looked for an earlier
   charge, then took an in-memory guard. A call that finished in between
   could have been paid twice; the single-use card's limit would have
   stopped the money, but we should not lean on that. It now reads again
   once it holds the guard. **Lesson: check after you lock, not only
   before.**
3. **A key sent in the clear.** The MCP server sent the agent key to
   whatever `ASE_API_URL` said. A typo like `http://` to a real host would
   have sent it unencrypted. It now refuses plain http except to
   localhost. **Lesson: validate configuration at start-up, where a
   mistake is cheap.**
4. **The test database was kinder than the real one.** Tests run on
   PGlite. Running the demo on a real Postgres 16 found the seed inserting
   columns the stand-in `auth.users` table did not have. **Lesson: run the
   real thing once before calling it done.**

5. **A green run, then a red one, with no code change.** After a
   docs-only commit, CI failed: a test's database setup took over 10
   seconds. This unit added a sixth test file that boots its own in-process
   Postgres, and all six ran at once. Measured: 2.15 GB at peak in
   parallel, 857 MB one at a time. They now run one at a time, as the
   database package already did. **Lesson: a flaky test is often a
   resource problem. Measure before you raise a timeout.**

## Numbers

The MCP server, measured on the build machine (5 cold starts each):

| Measure                     | Readable build | Minified |
| --------------------------- | -------------- | -------- |
| File size                   | 1,375 KiB      | 734 KiB  |
| Start to tool list          | ~85 ms         | ~76 ms   |
| Memory (resident)           | 64 MB          | 62 MB    |
| Bare `node`, for comparison | 36 MB          | 36 MB    |

- **No change made.** Minifying saves about 9 ms, once per Claude Desktop
  start, and 2 MB, and it makes error traces unreadable. Not worth it.
- Most of the file is zod (500 KiB), which the MCP SDK needs.
- In the end-to-end test every tool answers in under 80 ms, against an
  8-second wait budget. In the real demo the worker checks for work every
  300 ms and `request_spend` polls every 500 ms, so a card is ready in
  about a second.

API test suite, parallel against one file at a time:

| Measure     | Parallel | One at a time |
| ----------- | -------- | ------------- |
| Peak memory | 2,153 MB | 857 MB        |
| Wall time   | 8.0 s    | 14.1 s        |

## One line to post

My AI agent just paid a (mock) Vercel invoice with a single-use card it
never saw, after a person approved the first payment.
