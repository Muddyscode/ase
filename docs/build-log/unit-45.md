# Unit 45: a typed balance for runway

Michael asked on 18 December for runway without waiting for the bank link:
"make it possible for balance to be typed in... any user just types in the
balance." The bank link is on hold.

## What it does

- Anyone who sees the money types what is in the bank, in naira or dollars.
  The newest figure per currency counts; every earlier one is kept with who
  typed it and when.
- Runway = that balance divided by what was paid in the same currency per
  month at the recent pace (settled payments over the last 90 days, or the
  workspace's whole life if it is younger). Shown to a tenth of a month,
  always rounded down.
- A runway card on all three homes: right under the figure on the founder
  home, at the foot of the business and household homes (the household one
  is titled "How long the money lasts"). An arc fills as far as a year;
  reduced motion shows it at once. A figure older than 30 days is marked out
  of date.
- `GET /v1/balances` and `POST /v1/balances` (`{ currency, amountMinor }`).

## Files

- `db/migrations/0041_typed_balances.sql`: the table, `app.reads_money`, the
  check that the typer sees money, append-only, RLS.
- `packages/application/src/balances/`: ports, `runwayFor`, `listBalances`,
  `typeBalance`.
- `packages/adapters/src/postgres/balances-store.ts`.
- `packages/contracts/src/v1.ts`: `typeBalanceRequest`, `balanceItem`,
  `balancesResponse`.
- `apps/api/src/v1/balances.ts`, wired in `deps.ts` and `create-app.ts`.
- `apps/web/app/app/_home/RunwayCard.tsx`, `RunwayForm.tsx`,
  `balance-actions.ts`, `runway.ts`, styles in `home.css`.
- Tests: `packages/db/src/typed-balances.test.ts`,
  `packages/application/src/balances/balances.test.ts`,
  `apps/api/src/v1/balances.test.ts`, `apps/web/app/app/_home/runway.test.ts`,
  `apps/web/e2e/home.spec.ts`.

## Assumptions for Michael

1. "Any user" is read as every audience (founder, business, household) and
   every role that already sees money: owners, approvers, payers and finance
   viewers. Developers can't read money anywhere else, so they can't type or
   see a balance either. An agent key can't type one.
2. Runway is per currency with no exchange rate: naira balance against naira
   spending, dollar balance against dollar spending. Mixing them would mean
   guessing a rate.
3. The pace is read over the last 90 days of settled payments; a month is 30
   days. A younger workspace uses the days it has existed, at least one.
4. A figure older than 30 days is shown as out of date and asks to be typed
   again. Nothing reminds anyone yet; a notice could, if you want one.
5. Zero is a valid balance (an empty account). The most it takes is 10
   trillion.
6. Nothing is ever edited or deleted. A wrong figure is fixed by typing the
   right one, and the old one stays in the history.
7. When the bank link comes back, the order I'd suggest is linked balance
   first, then typed, then the paid-this-month figure. Not built.
8. Database update 0041 needs your yes before it goes on ase-dev.
