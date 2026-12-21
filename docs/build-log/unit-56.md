# Unit 56: Console payments (screen 58)

Built to Michael's rule of 21 December: operators see counts and states by
default; one payment's amount and payee open only after the operator types a
reason, which the activity log keeps. Lists show only a bank account's last 4
digits; the full number shows only after that logged reason.

## What it does

- **Database (0045, needs Michael's yes on ase-dev).**
  - `app.console_stage` maps a payment's status to the five stages the homes
    use: waiting, on its way, paid, stopped, needs a look.
  - `app.console_payment_counts` counts each workspace's payments by stage
    since a time. No amounts.
  - `app.console_payments` lists payments newest first, with state, rail,
    time and a bank payee's last 4 digits. No amount, no payee name, no task.
  - `app.console_open_payment` takes a reason of 10 to 500 characters, writes
    `open_payment` with the reason and the workspace to `admin_actions`, and
    only then answers the amount and the payee (name, bank, full account
    number; or biller and reference; or a card's merchant). Read and log are
    one statement, so neither happens without the other.
- **API.** `GET /v1/console/payments/counts?days=1|7|30`,
  `GET /v1/console/payments?workspaceId&stage&before&limit`,
  `POST /v1/console/payments/{id}/open` with `{ reason }`. All behind the
  console session. The open answer is sent with `Cache-Control: no-store`.
- **Console.** `/payments`: five stage tiles (press one to filter), a table
  of workspaces by stage (press a name to filter), and the payment list. Each
  row has Open: a reason field, then the amount and payee in place. Close
  hides it, and seeing it again needs a new reason, so every look is logged.

## Assumptions for Michael

1. **A reason is 10 characters or more.** Enough to say why ("customer asked
   about order 4821"), short enough not to slow a real check.
2. **Opening is a POST, not a page address.** An address with a payment's
   money in it could be shared or kept in browser history.
3. **Counts use when a payment was made**, over today, 7 days or 30 days on
   Lagos time from now, not by when it settled.
4. **Sandbox and live payments are both shown**, each marked, since operators
   look after both.
5. **The amount and payee are not kept on the page.** Reloading or closing
   loses them; a new look writes a new log line.

## Checks

- db: `console-payments.test.ts` (6) and the full suite, 599 pass.
- application 427, adapters 137, contracts 50, API 289 pass, including
  session and reason checks for the new routes.
- console: `tsc`, `eslint` clean, 42 unit tests, `next build` lists
  `/payments`.
