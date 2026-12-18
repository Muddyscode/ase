# Unit 25: plan and invoices (ADR 0018, 4.8)

## What was built

- `GET /v1/plan`: the plan for this workspace's audience, with the monthly
  price and the flat fee per settled payment, both in kobo.
- `GET /v1/invoices`: this workspace's monthly invoices, newest month
  first, a page at a time. The cursor is the last invoice's month
  (`YYYY-MM-01`). Sandbox workspaces have none, because `app.make_invoices`
  only bills live ones.
- `GET /v1/invoices/{id}`: one invoice with its settled payment count, the
  prices copied in when it was made, fees, total and status.
- Owners and finance viewers only (rule 5). Approvers, payers and
  developers get 403 before anything is read. An agent key gets 403.
- There is no endpoint to pay an invoice (rule 38). Issuing still goes
  through the `BillingProvider` port, whose placeholder charges nothing
  until Bachs is checked on its own site.
- Application: `getWorkspacePlan`, `listWorkspaceInvoices`,
  `getWorkspaceInvoice` and the `BillingStore` port. Adapters:
  `postgresBillingStore`. No migration: 0026 already grants `ase_app` what
  these reads need.

## Assumptions to check

1. **A workspace with no audience yet answers `409 conflict`** on
   `GET /v1/plan`, with "Say who this workspace is for first". ADR 0018
   didn't say. The other choice is `200` with `plan: null`, which would need
   a contract change.
2. **A malformed invoice id answers 404**, the same as an invoice in
   another workspace, so the answer doesn't tell the two apart.
3. **Contract additions:** the types `PlanResponse`, `InvoiceItem` and
   `InvoicesResponse` (the schemas were already there).

## Checks

- application 298 (+4), api 209 (+11 PGlite tests, 6 skipped). Typecheck
  and lint clean; prettier clean.
