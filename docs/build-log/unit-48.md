# Unit 48: repeating payments on screen

Screen 31 (`/app/repeating`) and the household home's first section (rule 14).

## What it does

- Lists every repeating payment, waiting ones first, then the soonest next date, then paused, then finished.
- Each card says what it pays, to whom, how often, how it ends, the next date and amount, and where it stands.
- The owner or an approver answers terms that wait, pauses, resumes and stops (rules 3, 11, 12). The person who set it up never sees Approve on their own terms. The API checks every step again.
- Stopping asks once more, because a stopped one never pays again.
- Resuming after new bank details asks the person to check the details on Payees first (rule 10).
- The owner sets one up: name, payee, amount in naira, weekly, monthly or yearly, first payment date (today in Lagos at the earliest), and how it ends (rule 2). A line under the dates says the schedule in words, including the 29th to 31st rule.
- The household home shows up to five live repeating payments above everything else. Developers don't see them (the API refuses them too).
- Nav: "Repeating" for everyone but developers; search finds the page.

## Assumptions (for Michael to confirm)

1. The setup form offers transfers to saved bank payees only. Bills to a biller (rule 1) exist in the API, but the web has no way to add a biller yet, so the form leaves bills out until it does.
2. Changing the terms of a running one, and setting an amount for one date of a bill that varies, are in the API but not on this screen yet. They come with billers.
3. Payees whose new bank details are still on hold are left out of the payee choices.
4. The founder and business homes don't get a repeating section; they reach the page from the nav. Rule 14 only asks for the household home to show them first.

## Tests

- `apps/web/app/app/repeating/words.test.ts`: 19 tests on dates, wording, order, and who may do what.
- `apps/web/e2e/repeating.spec.ts`: an owner adds a payee and sets one up; a missing amount points at its field; an approver reads but can't set up.
