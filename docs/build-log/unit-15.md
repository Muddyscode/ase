# Unit 15: The agent API, group 4.1 (part one)

Step 3 of the rebuild: the agent endpoints in ADR 0018, section 4.1. This
part adds the key's per-payment limit and the workspace pause to
`POST /v1/intents`. The per-day limit, the per-minute counter and the
request log need migration 0030, which is now live on ase-dev; they come in
the next part.

## What was built

- **Per-payment key limit.** An intent above `limit_per_payment_minor`
  answers `422 key_limit_exceeded` before the engine runs, and nothing is
  recorded. The limit is in naira. A dollar payment is compared at the rate
  read in step 0, rounded up. With no usable rate the payment goes on to
  the engine, whose `fx_rate` check sends it to a person.
- **The check comes after the Idempotency-Key lookup**, so a replay of an
  intent made before the limit was lowered is still answered with the
  stored intent.
- **Pause (rule 21).** While the workspace is paused, an intent the agent
  could have paid alone comes back waiting for a person. A block stays a
  block. Nothing is refused.
- **Where the pause shows.** The ADR's `reason: "paused"` is a decision check
  with rule and code `workspace_paused`, always last, after the 13 checks.
  It is kept apart from `intent_match`'s `paused` result, which means the
  sandbox's Claude checks are paused.
- **When the pause is read.** Inside the deciding transaction, at the moment
  the decision is written, with the app's row security (`app.pause_state`).

## Assumptions to confirm

1. The pause as a 14th check named `workspace_paused`, not a new field.
2. A key-limit refusal is not recorded as an intent.
3. Key limits are counted in naira, dollars at the step-0 rate.

## Checks

- domain 22 files, 483 tests; application 11 files, 214 tests; api 133
  (plus the real-Postgres file in CI, which gains a pause test).
- typecheck and lint clean for domain, application, adapters, api, web,
  mcp, worker, contracts.
