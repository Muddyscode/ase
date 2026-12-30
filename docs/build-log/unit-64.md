# Unit 64: branches, suppliers and bills

The first unit of supplier payments for restaurants with more than one branch
(ADR 0021, approved by Michael on 29 December). The API can now hold what a
business owes, to whom, and how much each supplier may be paid in a week.
**Nothing here pays.** The agent that pays bills is unit 65, and the screens
are unit 66.

## What was built

- **Rules** (`packages/domain/src/supplier`): where a supplier stands, when
  two bills look the same, and which bills fit the week.
- **Tables** (migration `0051`): `branches`, `suppliers`, `supplier_terms` and
  `supplier_bills`. The database checks the rules again, so a bug in the API
  can't get past them.
- **API**: `/v1/branches`, `/v1/suppliers` and `/v1/supplier-bills`. Agent keys
  are refused on all of them.

Each open bill comes back with a plan: the day it would be paid, and either an
empty list (it pays by itself) or the reasons it will ask a person.

## What the review found, all fixed

| Severity | Problem                                                                                  | Fix                                                                                              |
| -------- | ---------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------ |
| High     | A supplier whose payee was removed still showed as paying by itself                      | It asks. Saving the same account again brings the supplier back, with its invoices, unapproved   |
| High     | An owner could allow any weekly amount on an old sign-in                                 | Above ₦5,000,000 a week it needs a sign-in within 15 minutes, as approving such a payment does   |
| Medium   | Invoices "1/11" and "11/1" counted as one, so the second was refused                     | A break between two digits now counts                                                            |
| Low      | Adding a supplier while its bank details were changing could leave it on the old account | The payee is locked while the supplier is added. Read from the code: our tests run one at a time |

## What was measured

200 suppliers, 10 branches, 2,000 open bills and 20,000 cancelled ones, on the
in-memory test database in the cloud. Median of 20 requests:

| Request              | Before | After |
| -------------------- | ------ | ----- |
| List suppliers       | 10 ms  | 10 ms |
| List open bills      | 56 ms  | 57 ms |
| List cancelled bills | 105 ms | 7 ms  |
| Record a bill        | 12 ms  | 9 ms  |

Only the cancelled list was slow: it read and sorted every cancelled bill to
show 100. One index fixed it. Recording a bill did not get slower. The open
list was left alone, because 2,000 bills open at once is far more than a
restaurant has. It sends 1.1 MB at that size, so if a customer ever gets
there, it needs pages.

## Lessons

- **Save the yes with what was seen.** The owner's yes names the exact account
  they looked at. When the bank details change, the yes no longer matches, so
  no code has to remember to cancel it.
- **Never edit a bill.** A correction cancels the old one and adds a new one
  that names it. You can always see what was recorded, and by whom.
- **A retry must be safe.** Phones lose signal in the middle of a request. The
  same `Idempotency-Key` gives back the first bill, not a second one.
- **An index is a sorted list kept ready.** Without it the database reads every
  row to find the newest 100. It costs a little on each write, so add one only
  when a measurement asks for it.

## Before it works on the hosted site

Migration `0051` must be applied to `ase-dev`. It only adds tables. Until then
these routes answer 503 and everything else works.

## One line to post

> Àṣẹ can now hold a restaurant's suppliers and bills, and tell you before the
> due date which ones fit the limit you set, and why the others will ask.
