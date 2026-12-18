# Unit 55: Console plans and fees (console billing)

## What it is

A console page at `/plans`, linked from the rail as "Plans and fees". It
shows the three plans (ADR 0016 rules 32 to 36): Individual (household),
Founder and Business, each with its monthly price, its flat fee per paid
payment, and what a month comes to with 100 paid payments. "Change prices"
opens a small form: monthly price, fee, and a reason. Saving takes two
presses, the same armed button the console uses for other weighty steps.
The change applies from the next invoice, goes in the activity log with the
reason (rule 47), and the page says so.

A note at the top says invoices are made but charge nothing until Bachs is
confirmed (rule 38).

No backend change: `GET /v1/console/plans` and `PUT /v1/console/plans/:audience`
already existed (migration 0026, `app.admin_set_plan`).

Built from the spec while Figma can't be read; to be checked against the
console billing frame (7:1699) once it can.

## Assumptions to check

1. **The route is `/plans`.** The ADR's screen table has no row for console
   billing; the Figma file has a frame for it. "Plans and fees" says what
   the page holds.
2. **Household shows as "Individual"**, the pricing page's word (rule 32),
   with "Household workspaces" beside it.
3. **The form refuses prices above ₦10,000,000.** The database takes any
   whole number; the cap only catches a typo such as an extra zero.
4. **The example month uses 100 paid payments.** It is there so a change to
   the fee shows its effect; it is not a forecast.
5. **No list of past price changes on this page.** Each change is in the
   activity log with its reason. The `plan_changes` table has the before
   and after figures but no API reads it yet.
6. **No invoices across workspaces here.** The console reads workspaces but
   never their money (screen 57), and screen 58 waits on Michael's rule for
   what operators may see of payments.

## Tests

- format.test.ts: naira from kobo and back, the typed-amount parser (commas,
  the ₦ sign, decimals, the cap, junk), and the example month.
- The API's console tests already cover saving a plan, a missing reason and
  an unknown plan.
