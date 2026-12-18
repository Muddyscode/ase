# Unit 21: reading payments and checking one receipt (ADR 0018, 4.5)

## What was built

- `GET /v1/payments`: every intent of the workspace, newest first, 50 a
  page. Filters: `state` (one of the intent states), `payeeId`, `from` and
  `to` (days, both inclusive). `before` takes the `next` cursor of the
  previous page. Each item has the amount, what it is worth in naira and
  whether that price is locked, the agent, who prepared it and every answer
  people gave.
- `GET /v1/payments/{id}`: the dashboard's intent story (decisions,
  failure, cards by their last 4 digits, attempts, settlements) plus the
  payment item above and a short receipt summary: how many entries, the
  newest hash and the keys that signed them. Null until it is sealed.
- `GET /v1/receipts/{intentId}/verify`: checks that payment's entries on
  their own, each hash, signature and body, and that addenda follow its one
  receipt. Answers `ok` with the count, or the first entry that fails and
  why. Nothing sealed yet answers `ok: false` with `missing_receipt`.
- Owners, approvers, payers and finance viewers read all three; developers
  get 403. Another workspace's payment is 404.
- Domain: `verifyIntentEntries`, sharing one per-entry check with
  `verifyChain`. Application: `listPayments`, `getPayment`,
  `verifyIntentReceipt`. Adapters: `postgresPaymentsStore`, built on the
  approvals store's rows.
- Contracts: `paymentsQuery.state` is now one of the intent states (was
  any text). New `paymentItem`, `paymentsResponse`, `paymentReceipt`,
  `receiptVerifyResponse` and `paymentDetailResponse`. `INTENT_STATUSES`
  moved to its own file so v1 can use it without importing the index.

## Assumptions to check

1. Days are in the workspace's time zone, the one its approval ladder
   names (Africa/Lagos by default). 23:30 UTC on 1 March counts as 2 March.
2. The cursor is `<created at in ms>_<id>`, the same as the dashboard
   inbox, not the bare id ADR 0018 assumption 6 describes: two payments can
   share a time, so the id alone can't say where a page stops.
3. The per-payment check can't see the links to other payments' entries.
   A break between them is still found by the whole-chain check (the
   worker's, and `POST /v1/member/receipts/verify`).
4. The detail carries a receipt summary, not the receipt text. The full
   text stays at `GET /v1/member/receipts/{id}`.
5. Answer names stay null until migration 0031 is on ase-dev (as in
   unit 20).

## Waiting on Michael

`POST /v1/payments` (the payments desk) waits for his answer on how the
desk's naira and dollar mandates are read (unit 20, "Found").

## Checks

domain 496, application 280, adapters 89, contracts 48, api 178 (payments
7 new on PGlite, with a real seal and verify). Web, worker and MCP
typecheck. Lint and Prettier clean.
