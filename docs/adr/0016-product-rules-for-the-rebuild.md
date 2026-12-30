# ADR 0016: Product rules for the rebuild

- Status: Accepted (2026-12-16). You approved these rules and took option
  (a) for all five questions in section 4.
- Builds on: ADR 0003 (mandates and hard rules), ADR 0005 (schema, RLS,
  members), ADR 0007 (the intent check), ADR 0013 (sign-in and dashboard),
  ADR 0014 (developer access), ADR 0015 (the admin console)
- Design source: the Figma file "Àṣẹ product design · 63 screens"
  (16 Dec 2026), which you approved on 16 Dec.

## 1. Context

You approved 63 screens and asked for the complete rebuild. The screens
describe a bigger product than the code has today:

- Workspaces come in three kinds: a founder, a business and a household.
  The first onboarding answer picks the kind and shapes every step after it.
- A business has five roles, an approval ladder by amount, a payments desk
  for the people who pay, and a rule that nobody approves their own payment.
- The agent can be paused.
- Billing has plans per kind of workspace and a flat fee per payment.
- API keys are requested and approved by you, from three places.
- Your console moves out of the web app into its own app, at its own
  private address, with its own sign-in and a second factor.

What stays: the money, mandate, intent, receipt, rail, webhook and MCP
code from Units 1 to 12. It is built and tested, and the rebuild uses it.
This ADR sets the rules first, as you asked, before any database design.

Everything below is written in plain business terms. Section 5 lists what
I assumed, so you can correct it before any code exists.

## 2. Business rules

### 2.1 Workspaces and their kind

1. **Every workspace has a kind: founder, business or household.** The
   first onboarding question sets it (screen 39).
2. **The kind sets the defaults, not the limits of what is allowed.**
   - Founder: dollar and naira bills, runway on the home screen, approvals
     by the founders.
   - Business: a payments desk, five roles and an approval ladder.
   - Household: one owner and one optional trusted approver, repeating
     payments in plain words.
3. **The owner can change the kind** while the workspace has made no live
   payment. After that, only the Àṣẹ team can change it (Q1).
4. **Every workspace starts in the sandbox.** Nothing in this ADR moves
   real money. Going live is a later unit.

### 2.2 People and roles

5. **There are five roles.**

   | Role           | Can do                                                                 | Cannot do                       |
   | -------------- | ---------------------------------------------------------------------- | ------------------------------- |
   | Owner          | Everything, including people, billing, rules and closing the workspace | Approve a payment they prepared |
   | Approver       | Approve or decline payments up to their own limit                      | Change rules, people or billing |
   | Payer          | Prepare payments, upload invoices, pay inside the mandates             | Approve anything                |
   | Finance viewer | See payments, receipts and invoices, export them                       | Change anything                 |
   | Developer      | Request keys, manage webhooks, see request logs, sandbox only          | See or approve payments         |

6. **Every workspace always has at least one owner.** The last owner
   cannot be removed or leave.
7. **Nobody approves a payment they prepared,** in any workspace kind. If
   the agent prepared it, any approver with a high enough limit can approve.
8. **An approver has an approval limit in naira.** The owner sets it. An
   approver never sees an Approve button above their limit.
9. **A household has one owner and up to one trusted approver.** The other
   roles are hidden for households.
10. **Invitations are by email and expire after 7 days.** An invitation
    names the role and, for approvers, the limit.

### 2.3 The approval ladder

11. **Each workspace has one ladder of amounts.** The draft for a business
    (screen 50):
    - up to the mandate's per-payment limit (for example ₦600,000), to a
      known payee: the agent pays on its own;
    - above that, up to ₦5,000,000: one approver whose limit covers it;
    - above ₦5,000,000: the owner approves, then a second approver confirms.
12. **Mandates can be stricter than the ladder, never looser.** If a
    mandate says ask above ₦300,000, the agent asks above ₦300,000.
13. **These always need a person, whatever the amount:**
    - the first payment to a new payee, unless rule 13a covers it;
    - a payment between 22:00 and 06:00 Lagos time, if the mandate asks
      for a person at night. Off by default since 29 December 2026
      (Michael's call, migration 0049); before that it was on by default;
    - a payee whose bank details changed in the last 24 hours. The old
      details stay blocked for those 24 hours.

    **13a. A bill authorised ahead of time needs no second person inside its
    authority** (Michael's four rules, 29 December 2026; unit 68). An owner
    says once who is paid, how much and when. After that:

    - **Claude can't answer:** the bill is still paid when payee, amount and
      date match what was authorised. An answer Claude does give counts as
      for any payment, and nothing else about a timeout changes.
    - **A new payee's 24-hour wait** is skipped once the owner confirms the
      name the bank gave for the account, having signed in within the last
      15 minutes. Changed bank details always wait.
    - **Above the authorised amount** nothing is paid. Owners are told, and
      an owner can allow that one payment, for that one amount. Above the
      line in rule 11 where someone else approves, someone else still does.
    - **The first payment** to the payee is covered by the yes at set-up.

    Night, a paused agent, the hard limits and a possible duplicate still
    apply. The code covers repeating payments today; supplier payments follow
    the same rules once they are built (Michael, 29 December; ADR 0021).

14. **The engine's existing rules still decide first.** Hard rules, the
    Claude intent check, anomaly checks, the FX guard and the threshold
    (blueprint section 3) run as today. The ladder only decides who must
    say yes once a payment needs a person. The Claude check can only make
    a decision stricter (13a says what happens when it can't answer).
15. **An approval waits 24 hours.** If nobody with the right limit answers
    in 24 hours, the intent expires and no money moves. This is the
    existing rule.

### 2.4 Approving

16. **Approving takes a long press.** The button fills over 1.8 seconds.
    Letting go early cancels it.
17. **The amount, the payee and the bank account are read back on the
    approval sheet** before the press (screen 21).
18. **A fresh sign-in is needed for large approvals.** Above ₦5,000,000,
    the approver must have signed in within the last 15 minutes, or sign
    in again. A passkey can replace this later (Q4).
19. **Declining needs no reason, but offers one.** The person who prepared
    the payment is told who declined it.

### 2.5 Pausing the agent

20. **Any owner can pause the agent** for 1 hour, until 08:00 tomorrow
    Lagos time, or until resumed (screen 61).
21. **While paused, the agent cannot pay on its own.** Its requests still
    arrive and wait for a person, so nothing is lost.
22. **Payments already sent stay sent.** Pausing never reverses anything.
23. **People can still prepare and approve payments** while the agent is
    paused.
24. **Pausing and resuming are written to the activity log** with who and
    when, and every owner is told.

### 2.6 Uploads

25. **People can upload five kinds of paper:** supplier invoices, receipts
    for bills already paid, CSV lists of payees, bank statements, and
    business papers such as a CAC certificate.
26. **Files are PDF, PNG, JPG or CSV, up to 10 MB each.** They are stored in
    a private bucket and only members of the workspace can open them.
27. **What Àṣẹ reads from a file is a suggestion.** A person checks every
    payee and amount before it is saved. Nothing found in a file is paid
    on its own.
28. **Reading a file uses Claude and counts toward the $10 monthly cap.**
    At the cap, people type the details in by hand instead.
29. **A successful upload shows in our paid gold** (decision 12).

### 2.7 Notifications

30. **People get notices in the app and by email.** Each person chooses
    which (screen 60):
    - approvals waiting for them: on by default;
    - payments the agent made: a daily summary at 18:00 Lagos time;
    - blocked or failed payments: right away;
    - product news: off by default.
31. **A notice never carries a link that signs someone in or approves a
    payment.** It opens the app, and the app asks for sign-in as usual.

### 2.8 Plans, fees and billing

32. **Plans by kind** (decision 9):
    - Household (Individual on the pricing page): free, plus the fee per
      payment;
    - Founder: a monthly price, plus the fee per payment;
    - Business: a monthly price, plus the fee per payment.
33. **You set the prices.** The drafts you liked are ₦0, ₦15,000 and
    ₦45,000 a month, plus ₦50 a payment. Prices live in one settings
    table, so changing them needs no code change.
34. **The ₦50 fee is charged only on payments that were paid.** Blocked,
    declined, expired and failed payments are free.
35. **The fee is never a percentage of the payment.**
36. **The sandbox is free.** Plans and fees apply only to live workspaces.
37. **Invoices are made once a month by a scheduled job on Supabase.** They
    can be printed and downloaded as a PDF.
38. **Billing goes through Bachs (decision 8), behind an interface.** Until
    we confirm Bachs's site and how it charges, the code has a placeholder
    that makes invoices and charges nothing.

### 2.9 API keys

39. **You approve every key request**, sandbox and live (decision 10).
40. **People ask from three places:** the public Developers page
    (screen 52), the app's Developers > Keys (screen 30), and the developer
    line on the first onboarding screen. The console shows which one
    (screen 56).
41. **A key has scopes and limits.** Scopes: create payments, read
    receipts, manage webhooks. Adding payees is never a key scope.
    Limits: per payment, per day and requests a minute.
42. **A key is shown once.** After that, only its prefix. Owners can rotate
    or revoke it at any time.
43. **Agents that connect over MCP sign in with OAuth and need no key**
    (screen 28). The consent screen names the workspace and what the agent
    can and cannot do.

### 2.10 Your console

44. **The console is its own app at its own private address** (Option A).
    It is never linked from the site or the app.
45. **Only operators can sign in,** by email link plus a 6-digit code from
    an authenticator app. Any other address gets the same reply, so the
    page never confirms who is an operator.
46. **A console session ends after 8 hours, or 30 minutes idle.**
47. **Every console action is written down** in an append-only log (as
    ADR 0015 does today).
48. **Anyone who is not an operator sees the same Not found page** as the
    public site (screen 12).

### 2.11 Privacy and the site

49. **No analytics.** If any are added later, they will be cookieless and
    within free limits.
50. **The site keeps one cookie: the sign-in session.**

## 3. The 63 screens and where they live

Three apps: the public site and the web app share `apps/web`. The console
is the new `apps/console`.

| #   | Screen                | Route                        | App          |
| --- | --------------------- | ---------------------------- | ------------ |
| 01  | Preloader             | first visit to `/`           | web          |
| 02  | Landing               | `/`                          | web          |
| 03  | Product               | `/product`                   | web          |
| 04  | Developers            | `/developers`                | web          |
| 05  | Pricing               | `/pricing`                   | web          |
| 06  | Security              | `/security`                  | web          |
| 07  | About                 | `/about`                     | web          |
| 08  | Contact               | `/contact`                   | web          |
| 09  | Status                | `/status`                    | web          |
| 10  | Docs                  | `/docs`                      | web          |
| 11  | Terms and Privacy     | `/terms`, `/privacy`         | web          |
| 12  | Not found             | any unknown address          | web, console |
| 13  | Sign up               | `/sign-up`                   | web          |
| 14  | Sign in               | `/sign-in`                   | web          |
| 15  | Check your email      | `/sign-in/check-email`       | web          |
| 16  | Request a sandbox     | `/access`                    | web          |
| 17  | Request sent          | `/access/sent`               | web          |
| 18  | Request declined      | `/access/declined`           | web          |
| 19  | Approved, welcome     | `/welcome`                   | web          |
| 20  | Inbox                 | `/app/approvals`             | web          |
| 21  | Approval sheet        | `/app/approvals/[id]`        | web          |
| 22  | Intent detail         | `/app/payments/[id]`         | web          |
| 23  | Receipts              | `/app/receipts`              | web          |
| 24  | Receipt detail        | `/app/receipts/[id]`         | web          |
| 25  | Mandates              | `/app/mandates`              | web          |
| 26  | New or edit mandate   | `/app/mandates/[id]`         | web          |
| 27  | Agents                | `/app/agents`                | web          |
| 28  | Connect an agent      | `/oauth/consent`             | web          |
| 29  | Developers            | `/app/developers`            | web          |
| 30  | Keys                  | `/app/developers/keys`       | web          |
| 31  | Settings              | `/app/settings`              | web          |
| 32  | Console sign-in       | `/sign-in`                   | console      |
| 33  | Second factor         | `/sign-in/code`              | console      |
| 34  | Overview              | `/`                          | console      |
| 35  | Sandbox requests      | `/requests`                  | console      |
| 36  | People and sandboxes  | `/people`                    | console      |
| 37  | Claude and limits     | `/claude`                    | console      |
| 38  | Activity log          | `/activity`                  | console      |
| 39  | Who is Àṣẹ for        | `/setup`                     | web          |
| 40  | Founder questions     | `/setup/about` (founder)     | web          |
| 41  | Business questions    | `/setup/about` (business)    | web          |
| 42  | Individual questions  | `/setup/about` (household)   | web          |
| 43  | What you pay for      | `/setup/payees`              | web          |
| 44  | How much power        | `/setup/limits`              | web          |
| 45  | Who approves          | `/setup/team`                | web          |
| 46  | Founder home          | `/app` (founder)             | web          |
| 47  | Payments desk         | `/app/desk`                  | web          |
| 48  | Household home        | `/app` (household)           | web          |
| 49  | People and roles      | `/app/people`                | web          |
| 50  | Approval rules        | `/app/rules`                 | web          |
| 51  | Billing               | `/app/billing`               | web          |
| 52  | Request API access    | `/developers/request`        | web          |
| 53  | Key detail            | `/app/developers/keys/[id]`  | web          |
| 54  | Webhooks              | `/app/developers/webhooks`   | web          |
| 55  | Docs article          | `/docs/[slug]`               | web          |
| 56  | API key requests      | `/keys`                      | console      |
| 57  | Workspaces            | `/workspaces`                | console      |
| 58  | Payments              | `/payments`                  | console      |
| 59  | Payees                | `/app/payees`                | web          |
| 60  | Notifications         | `/app/notifications`         | web          |
| 61  | Pause the agent       | dialog on every `/app` page  | web          |
| 62  | Search                | Ctrl K on every `/app` page  | web          |
| 63  | First day, empty home | `/app` with nothing paid yet | web          |

Today's `/app/admin` page goes away once the console app is live. The
business home (`/app` for a business) opens the payments desk.

## 4. Questions, with your answers (all five: option a)

- **Q1. Changing a workspace's kind.** (a) The owner can change it until
  the first live payment, then only the Àṣẹ team. (b) Never, after
  onboarding.
- **Q2. Approval ladder for founders.** (a) Same ladder as a business, with
  the co-founder as approver. (b) No ladder: every founder approves
  everything above the limit.
- **Q3. Who can upload invoices.** (a) Owners, approvers and payers.
  (b) Owners only.
- **Q4. Passkeys.** (a) Email links now, passkeys in a later unit once I
  have checked what Supabase supports. (b) Build passkeys now.
- **Q5. When a fee is charged.** (a) ₦50 on each paid payment, billed
  monthly with the plan. (b) Taken from each payment as it is paid.

## 5. What I assumed (please correct any)

1. **The rebuild keeps Units 1 to 12.** Money, mandates, intents, the
   Claude check, rails, webhooks, receipts and MCP stay. Screens and the new
   rules are rebuilt around them.
2. **One web app for the site and the product** (`apps/web`), one new app
   for the console (`apps/console`). The API stays on Vercel (ADR 0014,
   Q7 a). The console is a second Vercel project on the free plan.
3. **Scheduled work runs on Supabase Cron:** the worker tick, the 18:00
   daily summary, expiring approvals and invitations, and monthly invoices.
   Nothing new is scheduled on Vercel.
4. **Email is sent through the same provider sign-in uses today** (Supabase
   Auth's mailer) until volume needs more. I will confirm its limits before
   relying on it for notices.
5. **Roles extend today's `members.role`.** `owner` and `approver` keep
   their meaning, and `payer`, `finance_viewer` and `developer` are added.
6. **Amounts in rules are naira.** A dollar mandate keeps its own dollar
   limits; the ladder compares the naira value at the locked FX quote.
7. **Day and night themes** are both built. Night is the default, and the
   glass toggle switches them.
8. **Motion uses CSS and small hooks,** no animation library, and every
   animation has a still version for people who turn motion off.
9. **Screens missing from the 63** (you mentioned some) are built when we
   reach the part they belong to, and added to this table.

## 6. What happens after you approve

Step 2 designs the data for these rules: new tables, checks and
row-level security, added as migrations after `0019`, each with tests.
Then the API shapes, then the design system, then the screens in the
order of the build plan.
