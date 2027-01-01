# ADR 0021: Supplier payments for restaurants with more than one branch

- Status: Accepted (2026-12-29). Michael approved the design with the answers
  marked in section 6. Unit 64 is built. Michael started unit 65 on 2026-12-30;
  section 10 lists what I decided while building it. Units 66 and 67 each wait
  for his go-ahead.
- Units: 64 to 67 (section 7)
- Builds on: ADR 0004 (rails and payees), ADR 0016 (product rules), ADR 0017
  (the payments desk), ADR 0018 (API shapes), ADR 0020 (setup limits), and the
  repeating payments of units 46 to 61
- Needed first: PR #80, merged on 2026-12-29. Before it, a payment to a payee
  added in the app was approved and then failed as it was sent.

## 1. The job

Michael chose the first customer on 29 December: Nigerian restaurants and food
businesses with more than one branch. The job, in the customer's words:

> Pay my regular suppliers on time, within my limits, and show me why.

They pay the same people every week, and the owner is often the bottleneck.
Bank transfers come first. Dollar cards come second.

One week in the life of the product:

1. The owner says yes to a supplier once: "Mama Nkechi Foods, up to ₦150,000 a
   week."
2. A branch records what it owes: "Yaba, invoice 1042, ₦85,000, due Friday."
3. On Friday at 09:00 the agent pays it. Nobody taps anything.
4. A bill that would pass ₦150,000 for the week waits for a yes. The question
   goes out the day before, so a yes still pays on time.
5. Every payment says why it was made, in one sentence, on a signed receipt.

## 2. What main does today

Read from the code at `fc6babb`.

| Part               | Today                                                                               | Enough for this job?                           |
| ------------------ | ----------------------------------------------------------------------------------- | ---------------------------------------------- |
| Saved payees       | Bank name check, a waiting period, and a hold when bank details change              | Yes                                            |
| Approvals          | Approver limits, two people above a line, 24 hours to answer                        | Yes, but notices appear only in the app        |
| Receipts           | Signed and chained, with every check recorded                                       | Yes, but they don't know a branch or invoice   |
| Bank transfers     | Monnify sandbox, or pretend providers when its keys are missing                     | Yes                                            |
| Repeating payments | Weekly transfers of one **fixed** amount. "Up to" amounts work for bills only       | No: a supplier's total changes every week      |
| Limits from setup  | Written for the workspace's first agent, not the desk that pays repeating transfers | No: "within my limits" would not be true       |
| Reading invoices   | The server can read a photo or PDF. No screen lets anyone upload one                | Half built                                     |
| Preparing payments | The API takes a one-off payment from a person. No screen does                       | Half built                                     |
| Branches           | Nothing                                                                             | No                                             |
| The agent itself   | The customer must bring one, with a key or by connecting an app                     | No: a restaurant owner has no agent to connect |

The last row matters most. We are selling "your payments agent", and this
customer needs the agent to be in the box.

## 3. Decision

**Every supplier payment starts as a bill, and one built-in agent pays bills.**

```
bill typed  ----+
invoice photo --+--> bill --> supplier agent --> existing rules --> transfer --> receipt
weekly regular -+    (branch,   (09:00 Lagos,    (budget, cap,      (Monnify     (with the
                      amount,    on its due       hold, Claude)      sandbox)     reason)
                      due date)  date)
```

### 3.1 The supplier agent

1. Each business workspace gets one built-in agent, the **supplier agent**. It
   has no key, so nothing outside Àṣẹ can act as it.
2. It is ordinary code on a schedule, not Claude deciding whom to pay. It can
   only turn a confirmed bill into a payment request.
3. It has its own naira rules: the most in a **week**, the most for one
   payment, the "ask me above" amount and the allowed hours. An owner's pause
   stops it.
4. Its requests go through the same engine, approvals, rails and receipts as
   any agent. There is no second way for money to move.

### 3.2 Suppliers: the owner's yes, given once

5. A **supplier** is a saved payee plus the owner's terms: the most to pay
   them in a week without asking.
6. **Only an owner sets or raises those terms.** A payer may suggest a
   supplier, but the agent pays nobody an owner has not said yes to.
7. A bill is paid without a tap when it fits **both** what is left of the
   supplier's week and the owner's "ask me above" amount. Payments made, on
   their way or waiting all count toward the week, so splitting one big bill
   into small ones does not get past it. Bills use the allowance in due-date
   order, so a later bill that is waiting, or that a person approved early,
   does not take the place of an earlier one that fits. What the agent has
   already paid without a tap always counts.
8. Anything outside that waits for a person. The weekly budget and the
   one-payment limit still stop a payment outright. The agent then leaves the
   bill unpaid and tells the owner which limit to change.
9. New bank details end the owner's yes. The owner confirms the new account,
   and the existing 24-hour hold still applies.

   Two rules Michael added on 2026-12-29, the same as for repeating bills:

   - **If the Claude check gives no answer, an authorised bill still pays.**
     Authorised means it goes to the exact account the owner said yes to, for
     the recorded amount, on its due date, and it fits rule 7 with nothing
     marked for a person. A check that does answer can still stop it or send
     it to a person.
   - **A new supplier skips the 24-hour wait** once the owner has confirmed the
     bank's own name for the account and signed in again. Changed bank details
     still wait.

   Both are built in unit 65, on the engine changes made for repeating bills.

### 3.3 Bills

10. A bill has a supplier, amount, due date and who recorded it, with a branch,
    invoice number and paper when there are any. Owners and payers record
    bills.
11. The same supplier and invoice number twice is refused. The same supplier,
    branch and amount, due fewer than 7 days apart, is marked "may be a repeat"
    and always waits for a person. A regular weekly bill is not marked.
12. **One bill has at most one live payment.** A new try is allowed only once
    the last one has ended with no money sent. The database enforces it. A
    transfer with an unknown result is never tried again; a person settles it,
    as today.
13. A weekly or monthly regular creates its bill 3 days before the due date.
    With a fixed amount it is ready to pay. With a changing amount it waits for
    the figure, and the people who record bills are reminded.
14. Recorded facts are never edited. A correction cancels the bill and makes a
    new one that names the old one.

### 3.4 On time

15. Bills are paid from 09:00 Lagos time on their due date, oldest due first.
16. The agent looks ahead. If a bill will need a yes, it asks at 09:00 the day
    before. A yes pays at once.
17. With no answer in 24 hours, it asks again the next morning, three times in
    all. Then the bill shows as overdue. A "no" closes the bill.
18. The home screen shows the week ahead: who is due, how much, what waits, and
    whether the wallet covers it.

### 3.5 Show me why

19. Each payment carries one plain sentence, built from the recorded checks and
    not written by Claude. For example: "Paid Mama Nkechi Foods ₦85,000 for
    invoice 1042, Yaba branch, due 8 January. ₦85,000 of the ₦150,000 you allow
    them each week. Recorded by Tunde."
20. The receipt gains optional fields: branch, invoice number, due date, who
    recorded the bill and the weekly allowance. Receipts without them read and
    verify exactly as before.

### 3.6 Branches

21. A branch is a name on a bill, a receipt and a filter, with totals. It does
    not hold money and has no limits of its own yet.

### 3.7 Invoice photos

22. What is read from a paper only fills in the form. A person confirms it
    before it becomes a bill (ADR 0016, rule 27).
23. **Bank details on an invoice are never used to pay.** They are compared
    with the saved account. If they differ, the bill waits for an owner with a
    warning, because "our account has changed" is a common fraud.

## 4. What changes in the code

- **Domain:** suppliers, bills, the weekly allowance and "what to do next" as
  pure rules. Schedule dates reuse the repeating module.
- **Database** (from `0051`): `branches`, `suppliers`, `supplier_terms`,
  `supplier_bills`, `supplier_bill_attempts` and `supplier_regulars`, with
  row-level security. `agents` gains a mark for the supplier agent, one per
  workspace.
- **Engine, two small changes:**
  - A standing approval may be used by the supplier agent. Today only the desk
    may. It may also be zero, which means "always ask".
  - The approval check learns who recorded the bill (question 1).
- **Setup:** for a business, the naira limits go to the supplier agent, and
  "daily cap" becomes "weekly cap". This changes ADR 0020 for businesses.
  Founders and households keep today's behaviour.
- **Unchanged:** ledger, rails, webhooks, receipt sealing, MCP and the desk.

## 5. Other ways I looked at

| Option                                          | Why not                                                                                                                                   |
| ----------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------- |
| Let repeating transfers vary ("up to")          | Smallest change. But there is no bill, invoice, branch or reason, and it runs on the desk, outside the owner's supplier limits            |
| Pay bills through the payments desk             | Reuses standing approvals as they are. But every payment counts as prepared by the owner, so an owner working alone can never approve one |
| Let Claude run the payments through MCP         | Good for developers, and it stays. A restaurant would need to set up an AI app first, and a schedule needs no AI                          |
| **A built-in agent that pays bills** (this ADR) | More to build: six tables and a runner. It keeps one path for money and makes "within my limits, and why" true                            |

The cost to accept: a business will have two ways to pay on a schedule,
repeating payments and supplier regulars. The business screens will lead with
suppliers. Repeating payments stay for rent and for households.

## 6. Questions for Michael

**Answered on 2026-12-29: (a) to all three.** Later that day Michael also let
suppliers skip the waiting period in Q2 (a); see rule 9.

**Q1. Can an owner approve a bill they recorded themselves?** Rule 7 says
nobody approves a payment they prepared.

- (a) An owner can, up to the two-person line (₦5,000,000 by default). Nobody
  else can. An owner could raise the supplier's allowance anyway, so refusing
  only blocks an owner who works alone. **My pick.** It relaxes rule 7 for
  supplier bills only.
- (b) Never. Every waiting bill an owner recorded needs a second person.

**Q2. Does the owner's yes to a supplier also cover the first payment?** Rule 13
sends every first payment to a person.

- (a) Yes. The owner has just seen the bank's own name for the account, and the
  waiting period still applies. New bank details still stop it. **My pick.**
- (b) No. The first payment to each supplier always waits.

PR #80 asks the same question about repeating payments. This answer would cover
suppliers only unless you say it covers both.

**Q3. Branch limits now or later?**

- (a) Later. Branches are names and totals first. **My pick.**
- (b) Now. Each branch gets a weekly limit and its staff see only their own
  bills. This adds about one more unit, because today every payer sees the
  whole workspace.

## 7. Build order

The review of unit 64 (2026-12-29) added three details:

- Allowing more than ₦5,000,000 a week needs a sign-in within 15 minutes, as
  approving one payment of that size does.
- A supplier whose payee was removed pays nothing by itself. Saving the same
  account again brings it back with its invoices, and an owner says yes again.
- "1/11" and "11/1" are two invoices. "INV-1042" and "inv 1042" are still one.

One unit at a time, each with its own pull request and your go-ahead. Unit 64
adds `branches`, `suppliers`, `supplier_terms` and `supplier_bills`. The other
tables in section 4, the mark on `agents` and the engine changes come with
unit 65.

| Unit | What you get                                                                                 | Done when                                                                       |
| ---- | -------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------- |
| 64   | Rules and tables for branches, suppliers and bills, with the API                             | The rules above are tested in the domain and again in the database              |
| 65   | The supplier agent pays bills on sandbox rails, asks early, and writes the reason            | A test runs a restaurant's week, and 1,000 bad-day runs pay no bill twice       |
| 66   | Screens: suppliers, bills, regulars, the week ahead, branches, and setup in restaurant words | An owner goes from sign-up to a paid supplier in the browser, with no developer |
| 67   | Invoice photos fill in the bill, with the bank account warning                               | A changed account on an invoice always waits for an owner                       |

After these, in this order: approval notices by email, then dollar cards for
software and imports. Each gets its own ADR.

## 8. What I assumed (please correct any)

1. **The amount a supplier is owed changes most weeks.** This is my judgement,
   not something customers told us. If amounts are mostly fixed, the repeating
   payments we have nearly do the job.
2. **An invoice may be a photo, a WhatsApp message or nothing at all.** So
   typing a bill must take under a minute, and the invoice number is optional.
3. **A week runs Monday to Sunday, Lagos time,** the same week the engine's
   budgets already use.
4. **A bill is paid in full, once.** No part payments, deposits or credit notes
   yet.
5. **Naira only, bank transfer only** in these four units.
6. **"Payer" is the right role for a branch manager.** They see every branch
   until Q3 (b) is built.
7. **Two branches owing one supplier the same amount on the same day** will send
   the second payment to a person, because the engine treats the same amount
   within 10 minutes as a possible duplicate. I would keep that.
8. **The supplier agent may make 120 requests an hour,** like the desk. The
   usual 30 would stop a business that pays 50 suppliers on a Friday. A sandbox
   also has a daily limit of 50 payment requests.
9. **The Claude check still runs on every bill.** With no answer, an authorised
   bill pays (rule 9) and any other bill waits for a person.
   `ANTHROPIC_API_KEY` was missing on the live API on 29 December, so until it
   is set, no bill there gets the check.
10. **The other live settings are yours to add:** the three Monnify sandbox
    values for transfers, and `SUPABASE_SECRET_KEY` for unit 67. Tests need
    none of them.
11. **Notices are in the app only.** An owner who does not open Àṣẹ will not
    know a bill is waiting. That weakens "on time", so email comes straight
    after unit 67.
12. **Sandbox money only.** This proves the whole job, but no real supplier is
    paid until live money is allowed, which waits for a Nigerian fintech
    lawyer's review.

## 9. A conflict in our own rules

CLAUDE.md says transfers go "only to payees an owner added". ADR 0018 (4.5) and
the code also let a payer add payees, and since ADR 0020 an agent's setup rules
cover every saved payee, after a first approval that an approver may give.

Rule 6 above settles it for suppliers: no owner's yes, no payment. The other
agents and the desk still follow ADR 0018. I have not changed that here. It
needs its own decision: change the code, or change the sentence.

## 10. What I decided while building unit 65 (please correct any)

There is one engine. The supplier agent asks for each payment with the same
call every other payment uses, and says beside it what an owner authorised, as
repeating payments do since unit 68 (migration 0052).

1. **Who may use that.** Only the desk and the supplier agent. The database
   checks each of the supplier agent's payments again: a recorded, open bill,
   in full, to the account an owner said yes to, inside the week, and never
   while another payment for that bill is out.
2. **"Ask me above" is the lower of two lines:** the one on the supplier
   agent's rules (₦600,000 to start with) and the two-person line. So a bill
   above ₦5,000,000 always needs two people, whatever one owner allows a week.
3. **Its first rules** are ₦10,000,000 a payment, ₦25,000,000 a week and 120
   requests an hour. An owner changes them on the rules page.
4. **The four rules, for a bill:**
   - Claude's check can't answer: a bill inside the allowance still pays. Any
     answer Claude does give counts.
   - A new payee waits 24 hours unless the owner confirmed the bank's own name
     within 15 minutes of signing in. Changed bank details always wait.
     Changing the allowance in those first 24 hours means confirming again.
   - A limit stops it: nothing is paid, and owners hear which limit on up to
     three mornings. It is looked at every four hours, or at once when the
     limit changes.
   - The owner's yes to the supplier covers the first payment.
5. **"The amount matches"** means the bill's recorded amount, inside what is
   left of the supplier's week.
6. **When a payment sends no money:** a bank or network error is tried twice
   more, as repeating payments are. A refusal, or money the bank sent back, is
   not. A payment the engine blocks is tried three times in all. After that a
   person presses "try again", which skips no rule.
7. **A yes covers one payment.** If a payment a person approved fails, the next
   try asks again. If Claude's check keeps sending an allowed bill to a person
   and nobody answers, it also stops after three.
8. **A bill with a payment out can't be cancelled or corrected.** Decline the
   payment, or wait for it to end. A payment whose result is unknown stays out
   until a person settles it, so the bill is never paid twice.
9. **A no closes the bill** and gives its invoice number back. The same supplier
   and amount recorded again within a week asks a person again, even inside the
   allowance.
10. **Regular bills** are made three days before they are due, in the name of
    the person who set them up. If that person no longer records bills here, or
    the branch closed, no bill is made and people are told. Dates that passed
    while the agent was paused are never caught up, as with repeating payments:
    people are told once and record what is still owed.
11. **Pausing the supplier agent stops everything it does,** notices too.
12. **Notices** about bills follow the "payment problems" switch.
13. **Left for unit 66:** the screens, and sending a business's setup limits to
    the supplier agent.
