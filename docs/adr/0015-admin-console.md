# ADR 0015: The admin console (sandbox access and Claude spend)

- Status: Proposed (2026-12-15). Business rules only. No schema and no code
  until you answer Q1 to Q6.
- Builds on: ADR 0005 (schema, RLS, `members`), ADR 0007 (the intent check
  and its 24-hour cache), ADR 0013 (sign-in, the dashboard), ADR 0014
  (sandbox keys, Q1: access by an allowlist you approve)

## 1. Context

ADR 0014 settled that sandbox access goes only to people you approve,
because every intent can cost a Claude call on your Anthropic key. You
asked for an admin dashboard where those requests arrive, with everything
else an admin needs.

Two things are true of the code today:

- There is no person above a workspace. `members.role` is `owner` or
  `approver`, and both belong to one workspace. An admin sees across all
  workspaces, so it is a new kind of person.
- Claude calls are not counted in money. `intent_checks` keeps each cached
  verdict and the model name, but not tokens, and a call that failed is not
  stored at all. So the console cannot show real Anthropic spend until each
  call is recorded (Q4).

## 2. Business rules

### 2.1 Who is an admin

1. **An admin is an operator of Àṣẹ, not a member of a workspace.** Admins
   are listed in their own table, by sign-in user id. The first row is you,
   added by hand in the SQL editor. There is no screen that makes someone an
   admin, so a bug in the website cannot create one (Q1).
2. **Every admin request is checked on the server.** The API checks the
   signed-in user against that table on every admin route. The website only
   hides the link; hiding it is not the protection.
3. **Every admin action is written down**, who, what, which sandbox and
   when, in an append-only log, the same way `member_actions` works.

### 2.2 Asking for access

4. **A person signs in first, then asks.** The sign-in link proves the
   email address is theirs. A signed-in person with no workspace sees
   "Request sandbox access" instead of the dashboard.
5. **The form asks three things:** their name, what they want to build
   (one or two sentences), and their company (optional). Nothing else.
6. **One open request per person.** Asking twice shows "Your request is
   waiting". After a rejection they can ask again after 30 days (Q6).

### 2.3 The queue

7. **Requests arrive in the console**, oldest first, each with email,
   name, what they want to build, company and when they asked. The console's
   menu shows how many are waiting.
8. **Approve** creates the sandbox exactly as ADR 0014, 2.2, rule 3 says:
   one agent, a $500 monthly cap with approval above $100, ₦2,000,000.00 of
   sandbox naira, two sample payees, 50 intents a day. The person becomes
   its owner. All of it happens at once or not at all, and approving twice
   creates one sandbox.
9. **Reject** takes an optional private note, which only admins see. The
   person sees "Your request was not approved" and the date they can ask
   again.
10. **Telling them.** On their next sign-in, an approved person lands on
    the Developers page, ready to make their key. How they learn that they
    were approved is Q2.

### 2.4 Watching sandboxes

11. **One row per sandbox:** owner's email, created, intents today against
    its daily limit, intents this month, Claude checks this month, cached
    answers this month (checks Claude was not asked again), last activity,
    and status (active or paused).
12. **Your Claude bill at a glance:** checks today and this month across
    all sandboxes, and the monthly limit from rule 15. With Q4 answered
    yes, this shows tokens and an estimated dollar figure as well.

### 2.5 Controls

13. **Pause a sandbox.** Its keys stop working on the next request, with a
    plain "This sandbox is paused" answer. Nothing is deleted. Resume
    undoes it.
14. **Change one sandbox's daily limit**, from 1 to 500 intents (the 500
    ceiling is my pick). Raising it for a serious tester does not raise it
    for everyone.
15. **A monthly limit on Claude checks across all sandboxes** (Q3). When it
    is reached, new sandbox intents are held for a person instead of asking
    Claude, the same thing that happens today with no Anthropic key. Your
    own live workspace is never counted or held by this limit.
16. **Remove access.** Pauses the sandbox and removes the person's
    membership. Their intents and receipts stay, because the receipt chain
    is append-only and a deleted link would break it (ADR 0011).
17. **Turn all Claude checks off**, one switch for every sandbox at once,
    for an emergency. Same effect as rule 15.

## 3. Questions for you

- **Q1. How admins are listed.** (a) Their own table, rows added by hand
  in the SQL editor (recommended); (b) a list of admin emails in a hosting
  variable.
- **Q2. How an approved person learns it.** (a) No automatic email at
  first: the console shows a ready note with the sign-in address for you
  to send yourself (recommended while requests are few, because it needs no
  new service or secret); (b) Supabase Auth sends them an invite, which
  needs the Supabase service key on the API; (c) an email service such as
  Resend, which needs an account and a key.
- **Q3. The monthly limit on Claude checks** across all sandboxes. Give a
  number. With the 24-hour cache, a repeated question is free.
- **Q4. Record each Claude call** (model, input and output tokens, success
  or failure) so the console shows real spend: (a) yes (recommended,
  because counting checks alone cannot tell a short call from a long one);
  (b) counts only.
- **Q5. Which unit.** (a) Build the console together with sandbox keys, as
  one unit, because approving is what creates a sandbox (recommended);
  Unit 13 (the owner's controls inside a workspace) stays separate and
  comes after. (b) Fold the console into Unit 13.
- **Q6. Asking again after a rejection.** 30 days (my pick), never, or at
  once.

## 4. Assumptions

- **A1.** The console is a part of the website at `/admin`, reading from
  new admin routes on the API. So it runs wherever ADR 0014, Q7 puts the
  website and the API. It adds no schedule and no background work.
- **A2.** Sandbox and live workspaces never mix. A person approved for a
  sandbox does not gain anything in a live workspace.
- **A3.** The 30-day wait (Q6), the 500 ceiling (rule 14) and the three
  form questions (rule 5) are my choices. Change any of them.
- **A4.** You are the only admin for now. More admins are more rows in the
  same table, with the same powers. Different levels of admin are not
  planned.
