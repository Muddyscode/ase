# Unit 34: One rule set per currency, and the payments desk (ADR 0018, 4.5)

## What was built

- **One rule set per currency (Michael's decision, 18 December).** An
  agent's mandate is now one rule set per currency, not one mandate whose
  newest version replaces every older one. A dollar card payment is judged
  by the agent's dollar rule set and a naira transfer by its naira one.
  - The engine asks for the mandate in force in the payment's currency
    (`mandateInForce(agent, now, currency)`), and so does an approval.
  - A rule set counts as revoked only when a later version in the same
    currency is revoked (`execution-store`).
  - `GET /v1/mandates` lists one item per agent and currency, so an agent
    with naira and dollar rules shows twice. The response shape is the same.
  - `PUT /v1/mandates/{id}` edits that rule set only. It refuses a change of
    currency (400, field `currency`).
  - No database change. The tables already allowed this.
- **The payments desk: `POST /v1/payments`.** An owner or payer prepares a
  payment. It goes through the same engine as an agent's, as the
  workspace's desk agent (migration 0028), and records who prepared it in
  `prepared_by`, so that person can't approve it (rule 7).
  - Body: the same as `POST /v1/intents`, except that `task` is optional.
    Without one, the task reads "A person prepared this payment on the
    payments desk."
  - An `Idempotency-Key` header is required, at most 200 characters. The
    stored key is `<user id>:<key>`.
  - Answers: 201 with the payment's detail (the same body as
    `GET /v1/payments/{id}`); 201 with `Idempotent-Replayed: true` on a
    replay; 202 while the first request is still being decided; 422
    `idempotency_key_reused`; 429 in a sandbox over its daily number; 403
    for approvers, developers and finance viewers.
  - A workspace pause doesn't hold a desk payment. It still goes to a
    person when the ladder says so.
  - The Claude intent check and every other rule still run.

## Decisions to check (architectural assumptions)

1. **Two people's keys never collide.** The desk is one agent shared by
   every owner and payer, so the stored key is prefixed with the person's
   user id. Two people who send the same key make two payments.
2. **Version numbers count across currencies.** Trigger 0007 makes each new
   version one more than the agent's highest version in any currency, and
   no earlier than that version's start. So editing the naira rule set
   after a dollar version was scheduled for later makes the new naira
   version start at that later time too. Changing this needs a migration.
3. **Only owners and payers prepare.** The database (0023) would also allow
   an approver. The API is the stricter of the two, as ADR 0018, 4.5 says
   (roles O and P).
4. **The desk is exempt from a pause because the agent row says it is the
   desk** (`agents.is_desk`), not because a person prepared it. The desk row
   can't change (0028), so the two always agree.
5. **The agent's own views (budget, payees) still read the newest rule set**
   when they are not given a currency. Ordinary agents have one currency.

## Tests

- `packages/application/src/payments/desk.test.ts`: who may prepare, the
  default task, per-person keys, the currency of the rule set, the pause
  (held for an agent, not for the desk), a key that is too long, a
  workspace with no desk.
- `packages/application/src/rules/rules.test.ts`: two rule sets edit on
  their own; version numbers count across both; a currency change is
  refused.
- `apps/api/src/v1/payments.test.ts` (PGlite, every migration): the
  payment is the desk's and `prepared_by` is written; replay, changed body,
  another person's same key; roles; the header, content type, body and
  currency checks.
- `apps/api/src/v1/rules.test.ts` and `apps/worker/src/postgres.test.ts`
  now expect one rule set per currency.
